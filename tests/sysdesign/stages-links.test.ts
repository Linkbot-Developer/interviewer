import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const afterState = vi.hoisted(() => ({ callbacks: [] as Array<() => unknown> }));
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: (fn: () => unknown) => void afterState.callbacks.push(fn) };
});
const jar = vi.hoisted(() => ({ map: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.map.has(name) ? { name, value: jar.map.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.map.set(name, value),
    delete: (name: string) => void jar.map.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { regenerateInviteAction, reopenInterviewAction } from "@/app/dashboard/actions";
import { sendNextLink } from "@/app/dashboard/stages/actions";
import { POST as consentPost } from "@/app/api/meeting/consent/route";
import { POST as startPost } from "@/app/api/interview/start/route";
import { GET as stateGet } from "@/app/api/interview/state/route";
import { authenticate, startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, rateLimits } from "@/lib/db/schema";
import { NOTICE_VERSION } from "@/lib/env";
import { templateGuide } from "@/lib/guide/mock";
import { CANDIDATE_COOKIE, candidateFromSession, consumeInvite, generateToken, hashToken, sessionCookieValue } from "@/lib/invite";
import { initialState } from "@/lib/interview/state";
import { MEETING_NOTICE_VERSION } from "@/lib/meetings/import";
import { effectiveMeetingNoticeVersion, effectiveNoticeVersion } from "@/lib/processors";
import { loadStageContext } from "@/lib/stages/api";

// b1 step 4: one link predicate (design-v2 D2, D3), table-driven over every (state x entry point).

const ENV_EMAIL = "boss@example.com";
const ENV_PASSWORD = "bootstrap-password-1";
const H = 3_600_000;
let db: Db;
let seq = 0;

const saltHash = (pw: string) => {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(pw, salt, 64).toString("hex")}`;
};

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-stages-links-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
  process.env.SESSION_SECRET = "x".repeat(40);
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.APP_URL = "http://localhost:3000";
  delete process.env.ANTHROPIC_API_KEY;
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
  const input = { title: "Finance Lead", description: "Billing and reconciliation.", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: new Date(), updatedAt: new Date() });
});
beforeEach(async () => {
  jar.map.clear();
  await db.delete(rateLimits);
});
afterEach(() => vi.useRealTimers());

async function signIn() {
  const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
  await startSession(who!.email, who!.userId);
}

type Variant = "open" | "early" | "closed_window" | "confirming" | "pred_held" | "cancelled" | "app_rejected" | "deleted" | "token_expired" | "consumed" | "busy";
const VARIANTS: Variant[] = ["open", "early", "closed_window", "confirming", "pred_held", "cancelled", "app_rejected", "deleted", "token_expired", "consumed", "busy"];

/** Stage 1 of a scheduled two-stage (three with "busy") application, in the given situation. Returns stage 1's token and id. */
async function seed(variant: Variant, kind: "ai" | "meeting" = "ai") {
  const n = ++seq;
  const now = Date.now();
  const appId = `app${n}`;
  const token = generateToken();
  const token0 = generateToken();
  await db.insert(applications).values({ id: appId, jobId: "job1", mode: "scheduled", status: variant === "app_rejected" ? "rejected" : "active", createdAt: new Date(now - 24 * H) });
  const base = { jobId: "job1", name: "Sam Lee", email: `sam${n}@example.com`, applicationId: appId, createdAt: new Date(now - 24 * H) };
  const proceeded = variant !== "confirming" && variant !== "pred_held";
  await db.insert(candidates).values({
    ...base, id: `s0_${n}`, stageIndex: 0, stageId: "screen", tokenHash: hashToken(token0), tokenExpiresAt: new Date(now + 24 * H), tokenConsumedAt: new Date(now - 20 * H), status: "completed", completedAt: new Date(now - 19 * H),
    decision: variant === "pred_held" ? "hold" : proceeded ? "proceed" : null, decisionAt: proceeded ? new Date(now - 18 * H) : null, sessionHash: hashToken("k0"),
  });
  const window = variant === "early" ? [now + H, now + 2 * H] : variant === "closed_window" ? [now - 2 * H, now - 60_000] : [now - H, now + H];
  await db.insert(candidates).values({
    ...base, id: `s1_${n}`, stageIndex: 1, stageId: "deep", kind, meetingProvider: kind === "meeting" ? "zoom" : null,
    tokenHash: hashToken(token), tokenExpiresAt: new Date(variant === "token_expired" ? now - 1000 : now + 48 * H),
    openAt: new Date(window[0]!), closeAt: new Date(window[1]!),
    cancelledAt: variant === "cancelled" ? new Date(now - 1000) : null, deletedAt: variant === "deleted" ? new Date(now - 1000) : null,
    status: variant === "consumed" ? "started" : "invited", tokenConsumedAt: variant === "consumed" ? new Date(now - 5000) : null,
  });
  if (variant === "busy") {
    await db.insert(candidates).values({ ...base, id: `s2_${n}`, stageIndex: 2, stageId: "final", tokenHash: hashToken(generateToken()), tokenExpiresAt: new Date(now + 48 * H), status: "started", sessionHash: hashToken("k2") });
  }
  return { token, id: `s1_${n}`, appId, now };
}

const post = (url: string, body: unknown, ip = "9.9.9.9") => new Request(`http://localhost${url}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });

describe("start (consumeInvite): only an open stage inside its window passes", () => {
  const EXPECT: Record<Variant, string> = {
    open: "ok", early: "not_open_yet", closed_window: "closed", confirming: "not_open_yet", pred_held: "not_open_yet",
    cancelled: "cancelled", app_rejected: "cancelled", deleted: "deleted", token_expired: "expired", consumed: "used", busy: "busy",
  };
  for (const v of VARIANTS) {
    it(`${v} -> ${EXPECT[v]}`, async () => {
      const { token } = await seed(v);
      const r = await consumeInvite(db, token, { mode: "voice", state: initialState() });
      expect(r.ok ? "ok" : r.reason).toBe(EXPECT[v]);
      if (!r.ok && v === "early") expect(r).toMatchObject({ openAt: expect.any(Number) });
    });
  }
  it("a start is refused while another session of the application is started, then allowed once it ends", async () => {
    const { token, appId } = await seed("busy");
    expect((await consumeInvite(db, token, { mode: "voice", state: initialState() })).ok).toBe(false);
    await db.update(candidates).set({ status: "completed" }).where(eq(candidates.applicationId, appId));
    expect((await consumeInvite(db, token, { mode: "voice", state: initialState() })).ok).toBe(true);
  });
});

describe("start route: 425 not_open_yet with openAt, never counted by the limiter", () => {
  it("50 early clicks from one address do not block a valid start", async () => {
    const early = await seed("early");
    const notice = effectiveNoticeVersion();
    for (let i = 0; i < 50; i++) {
      const res = await startPost(post("/api/interview/start", { token: early.token, consent: true, mode: "voice", noticeVersion: notice }));
      expect(res.status).toBe(425);
      if (i === 0) expect(await res.json()).toMatchObject({ error: "not_open_yet", openAt: expect.any(Number) });
    }
    expect(await db.select().from(rateLimits)).toHaveLength(0);
    const open = await seed("open");
    const ok = await startPost(post("/api/interview/start", { token: open.token, consent: true, mode: "voice", noticeVersion: notice }));
    expect(ok.status).toBe(200);
  });
  it("a cancelled link answers 410 with the generic text and a closed window 410", async () => {
    for (const v of ["cancelled", "app_rejected", "closed_window"] as const) {
      const s = await seed(v);
      const res = await startPost(post("/api/interview/start", { token: s.token, consent: true, mode: "voice", noticeVersion: effectiveNoticeVersion() }));
      expect(res.status, v).toBe(410);
    }
  });
});

describe("meeting consent (agree): same predicate", () => {
  const EXPECT: Partial<Record<Variant, number>> = { open: 200, early: 425, closed_window: 410, confirming: 425, pred_held: 425, cancelled: 410, app_rejected: 410, deleted: 410 };
  for (const [v, status] of Object.entries(EXPECT) as [Variant, number][]) {
    it(`${v} -> ${status}`, async () => {
      const s = await seed(v, "meeting");
      const res = await consentPost(post("/api/meeting/consent", { token: s.token, choice: "agree", noticeVersion: effectiveMeetingNoticeVersion() }));
      expect(res.status).toBe(status);
    });
  }
});

describe("the page loader (loadStageContext)", () => {
  const VIEW: Record<Variant, string | undefined> = {
    open: "open", early: "not_open_yet", closed_window: "closed", confirming: "confirming", pred_held: "confirming", cancelled: "cancelled",
    // An erased multi-stage application says so (b2's requirement); a single-session link stays "not valid" (next test).
    app_rejected: "cancelled", deleted: "withdrawn", token_expired: "open", consumed: "open", busy: "open",
  };
  for (const v of VARIANTS) {
    it(`${v} -> ${VIEW[v] ?? "undefined"}`, async () => {
      const { id } = await seed(v);
      const ctx = await loadStageContext(db, { id });
      expect(ctx?.view).toBe(VIEW[v]);
      if (ctx) expect(ctx).toMatchObject({ stageN: 2, stageM: v === "busy" ? 3 : 2, agencyTz: expect.any(String) });
    });
  }
  it("a combined single-session row has no stage context", async () => {
    await db.insert(candidates).values({ id: "plain", jobId: "job1", name: "n", email: "e", tokenHash: hashToken("plain"), tokenExpiresAt: new Date(Date.now() + H), createdAt: new Date() });
    expect(await loadStageContext(db, { id: "plain" })).toBeUndefined();
  });
});

describe("cookie sessions (every /api/interview/*, avatar, stt, tts and the page go through candidateFromSession)", () => {
  async function started(variant: "started" | "completed" | "cancelled" | "app_rejected" | "deleted" | "cancelled_hash_cleared") {
    const n = ++seq;
    const appId = `capp${n}`;
    await db.insert(applications).values({ id: appId, jobId: "job1", mode: "gated", status: variant === "app_rejected" ? "rejected" : "active", createdAt: new Date() });
    const key = generateToken();
    const id = `cs${n}`;
    await db.insert(candidates).values({
      id, jobId: "job1", name: "n", email: "e", applicationId: appId, tokenHash: hashToken(generateToken()), tokenExpiresAt: new Date(Date.now() + H), createdAt: new Date(),
      status: variant === "completed" ? "completed" : "started", sessionHash: variant === "cancelled_hash_cleared" ? null : hashToken(key), startedAt: new Date(), lastSeenAt: new Date(), state: initialState(),
      cancelledAt: variant === "cancelled" || variant === "cancelled_hash_cleared" ? new Date() : null, deletedAt: variant === "deleted" ? new Date() : null,
    });
    return { id, cookie: sessionCookieValue(id, key) };
  }
  const EXPECT = { started: true, completed: true, cancelled: false, app_rejected: false, deleted: false, cancelled_hash_cleared: false } as const;
  for (const [v, ok] of Object.entries(EXPECT) as [keyof typeof EXPECT, boolean][]) {
    it(`${v} -> ${ok ? "session" : "none"}`, async () => {
      const { id, cookie } = await started(v);
      expect((await candidateFromSession(db, cookie))?.id).toBe(ok ? id : undefined);
      jar.map.set(CANDIDATE_COOKIE, cookie);
      const res = await stateGet();
      expect(res.status).toBe(ok ? 200 : 401);
    });
  }
  it("withdraw (forWithdraw) still finds a cancelled or rejected session, never a deleted one", async () => {
    for (const [v, found] of [["cancelled", true], ["app_rejected", true], ["deleted", false]] as const) {
      const { id, cookie } = await started(v);
      expect((await candidateFromSession(db, cookie, { forWithdraw: true }))?.id, v).toBe(found ? id : undefined);
    }
  });
  it("cancelling a started session clears its session hash", async () => {
    const { cancelSession } = await import("@/lib/stages/links");
    const { id, cookie } = await started("started");
    await cancelSession(db, id, new Date());
    const [row] = await db.select().from(candidates).where(eq(candidates.id, id));
    expect(row).toMatchObject({ sessionHash: null });
    expect(row!.cancelledAt).not.toBeNull();
    expect(await candidateFromSession(db, cookie)).toBeUndefined();
  });
});

describe("recruiter entry points: regenerate, reopen, sendNextLink", () => {
  const REGEN_OK: Record<Variant, boolean> = {
    open: true, early: true, closed_window: false, confirming: false, pred_held: false, cancelled: false, app_rejected: false, deleted: false, token_expired: true, consumed: false, busy: true,
  };
  for (const v of VARIANTS) {
    it(`regenerate ${v} -> ${REGEN_OK[v] ? "new link" : "refused"}`, async () => {
      await signIn();
      const { id } = await seed(v);
      const r = await regenerateInviteAction(id);
      expect(r.ok).toBe(REGEN_OK[v]);
    });
  }
  it("regenerate on a refused stage leaves the old token as it was", async () => {
    await signIn();
    const { id, token } = await seed("cancelled");
    await regenerateInviteAction(id);
    const [row] = await db.select().from(candidates).where(eq(candidates.id, id));
    expect(row!.tokenHash).toBe(hashToken(token));
  });

  const REOPEN: [string, Partial<typeof candidates.$inferInsert>, Partial<typeof applications.$inferInsert>, boolean][] = [
    ["started, active application", {}, {}, true],
    ["cancelled stage", { cancelledAt: new Date() }, {}, false],
    ["rejected application", {}, { status: "rejected" }, false],
    ["deleted", { deletedAt: new Date() }, {}, false],
  ];
  for (const [name, patch, appPatch, ok] of REOPEN) {
    it(`reopen: ${name} -> ${ok ? "new link" : "refused"}`, async () => {
      await signIn();
      const n = ++seq;
      await db.insert(applications).values({ id: `rapp${n}`, jobId: "job1", mode: "gated", status: "active", createdAt: new Date(), ...appPatch });
      await db.insert(candidates).values({ id: `rc${n}`, jobId: "job1", name: "n", email: "e", applicationId: `rapp${n}`, tokenHash: hashToken(generateToken()), tokenExpiresAt: new Date(Date.now() + H), createdAt: new Date(), status: "started", startedAt: new Date(), lastSeenAt: new Date(), tokenConsumedAt: new Date(), sessionHash: hashToken("k"), state: initialState(), ...patch });
      expect((await reopenInterviewAction(`rc${n}`)).ok).toBe(ok);
    });
  }

  it("sendNextLink: one link per unsent stage, then 'already issued'; never for planned, cancelled, rejected or expired stages", async () => {
    await signIn();
    const open = await seed("open");
    await db.update(candidates).set({ linkIssuedAt: null }).where(eq(candidates.id, open.id));
    const first = await sendNextLink(open.id);
    expect(first.ok).toBe(true);
    expect(first.link).toMatch(/\/i\//);
    const second = await sendNextLink(open.id);
    expect(second).toMatchObject({ ok: false, error: expect.stringMatching(/already issued/i) });
    // "early" (a future window, predecessor proceeded) is allowed since round 3: the link may go out before its window (stages-b1-round2).
    for (const v of ["cancelled", "app_rejected", "token_expired", "closed_window", "confirming", "deleted"] as const) {
      const s = await seed(v);
      await db.update(candidates).set({ linkIssuedAt: null }).where(eq(candidates.id, s.id));
      const r = await sendNextLink(s.id);
      expect(r.ok, v).toBe(false);
      expect(r.link, v).toBeUndefined();
    }
  });
});

describe("source scan: every token-to-session path goes through the predicate", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : []; });
  const files = walk(path.join(root, "src"));
  it("only invite.ts and the links module read candidates by session_hash or token_hash", () => {
    const readers = files.filter((f) => /sessionHash|tokenHash/.test(readFileSync(f, "utf8")) && /from\(candidates\)|update\(candidates\)/.test(readFileSync(f, "utf8"))).map((f) => path.relative(root, f));
    // Allowed: the predicate's home, the reopen/regenerate actions (which add the guard), erasure (clears them) and the invite creators.
    const allowed = new Set(["src/lib/invite.ts", "src/lib/stages/links.ts", "src/app/dashboard/actions.ts", "src/lib/retention.ts", "src/lib/retention-columns.ts", "src/lib/stages/invite-applicant.ts", "src/lib/stages/decide.ts"]);
    expect(readers.filter((r) => !allowed.has(r))).toEqual([]);
  });
  it("every route that serves a candidate session uses candidateFromSession or getCandidateSession", () => {
    const routes = files.filter((f) => /src\/app\/api\/(interview|avatar|stt|tts)\//.test(f.split(path.sep).join("/")));
    expect(routes.length).toBeGreaterThanOrEqual(10);
    // start and adjustment take the token itself: start consumes it through the predicate, adjustment asks refusalFor.
    const byToken: Record<string, RegExp> = { "src/app/api/interview/start/route.ts": /consumeInvite/, "src/app/api/interview/adjustment/route.ts": /refusalFor/ };
    for (const f of routes) {
      const rel = path.relative(root, f).split(path.sep).join("/");
      const want = byToken[rel] ?? /candidateFromSession|getCandidateSession/;
      expect(want.test(readFileSync(f, "utf8")), rel).toBe(true);
    }
  });
  it("NOTICE constants are untouched by this step", () => {
    expect(NOTICE_VERSION).toMatch(/^2026/);
    expect(MEETING_NOTICE_VERSION).toMatch(/^meeting-/);
  });
});
