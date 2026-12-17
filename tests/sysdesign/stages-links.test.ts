import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { POST as consentPost } from "@/app/api/meeting/consent/route";
import { POST as startPost } from "@/app/api/interview/start/route";
import { GET as stateGet } from "@/app/api/interview/state/route";
import type { Db } from "@/lib/db";
import { applications, candidates, rateLimits } from "@/lib/db/schema";
import { CANDIDATE_COOKIE, candidateFromSession, consumeInvite, generateToken, hashToken, sessionCookieValue } from "@/lib/invite";
import { initialState } from "@/lib/interview/state";
import { effectiveMeetingNoticeVersion, effectiveNoticeVersion } from "@/lib/processors";
import { loadStageContext } from "@/lib/stages/api";
import { cancelSession } from "@/lib/stages/links";
import { candidateRow } from "../helpers/app-db";
import { jar } from "../helpers/next-request";
import { H, VARIANTS, openLinksDb, seed, type Variant } from "./stages-links-fixture";

let db: Db;
let seq = 0;

beforeAll(async () => {
  db = await openLinksDb();
});
beforeEach(async () => {
  jar.clear();
  await db.delete(rateLimits);
});

const post = (url: string, body: unknown, ip = "9.9.9.9") => new Request(`http://localhost${url}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });

describe("start (consumeInvite): only an open stage inside its window passes", () => {
  const EXPECT: Record<Variant, string> = {
    open: "ok", early: "not_open_yet", closed_window: "closed", confirming: "not_open_yet", pred_held: "not_open_yet",
    cancelled: "cancelled", app_rejected: "cancelled", deleted: "deleted", token_expired: "expired", consumed: "used", busy: "busy",
  };
  for (const v of VARIANTS) {
    it(`${v} -> ${EXPECT[v]}`, async () => {
      const { token } = await seed(db, v);
      const r = await consumeInvite(db, token, { state: initialState() });
      expect(r.ok ? "ok" : r.reason).toBe(EXPECT[v]);
      if (!r.ok && v === "early") expect(r).toMatchObject({ openAt: expect.any(Number) });
    });
  }
  it("a start is refused while another session of the application is started, then allowed once it ends", async () => {
    const { token, appId } = await seed(db, "busy");
    expect((await consumeInvite(db, token, { state: initialState() })).ok).toBe(false);
    await db.update(candidates).set({ status: "completed" }).where(eq(candidates.applicationId, appId));
    expect((await consumeInvite(db, token, { state: initialState() })).ok).toBe(true);
  });
});

describe("start route: 425 not_open_yet with openAt, never counted by the limiter", () => {
  it("50 early clicks from one address do not block a valid start", async () => {
    const early = await seed(db, "early");
    const notice = effectiveNoticeVersion();
    for (let i = 0; i < 50; i++) {
      const res = await startPost(post("/api/interview/start", { token: early.token, consent: true, mode: "voice", noticeVersion: notice }));
      expect(res.status).toBe(425);
      if (i === 0) expect(await res.json()).toMatchObject({ error: "not_open_yet", openAt: expect.any(Number) });
    }
    expect(await db.select().from(rateLimits)).toHaveLength(0);
    const open = await seed(db, "open");
    const ok = await startPost(post("/api/interview/start", { token: open.token, consent: true, mode: "voice", noticeVersion: notice }));
    expect(ok.status).toBe(200);
  });
  it("a cancelled link answers 410 with the generic text and a closed window 410", async () => {
    for (const v of ["cancelled", "app_rejected", "closed_window"] as const) {
      const s = await seed(db, v);
      const res = await startPost(post("/api/interview/start", { token: s.token, consent: true, mode: "voice", noticeVersion: effectiveNoticeVersion() }));
      expect(res.status, v).toBe(410);
    }
  });
});

describe("meeting consent (agree): same predicate", () => {
  const EXPECT: Partial<Record<Variant, number>> = { open: 200, early: 425, closed_window: 410, confirming: 425, pred_held: 425, cancelled: 410, app_rejected: 410, deleted: 410 };
  for (const [v, status] of Object.entries(EXPECT) as [Variant, number][]) {
    it(`${v} -> ${status}`, async () => {
      const s = await seed(db, v, "meeting");
      const res = await consentPost(post("/api/meeting/consent", { token: s.token, choice: "agree", noticeVersion: effectiveMeetingNoticeVersion() }));
      expect(res.status).toBe(status);
    });
  }
});

describe("the page loader (loadStageContext)", () => {
  const VIEW: Record<Variant, string | undefined> = {
    open: "open", early: "not_open_yet", closed_window: "closed", confirming: "confirming", pred_held: "confirming", cancelled: "cancelled",
    app_rejected: "cancelled", deleted: "withdrawn", token_expired: "open", consumed: "open", busy: "open",
  };
  for (const v of VARIANTS) {
    it(`${v} -> ${VIEW[v] ?? "undefined"}`, async () => {
      const { id } = await seed(db, v);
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
      jar.set(CANDIDATE_COOKIE, cookie);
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
    const { id, cookie } = await started("started");
    await cancelSession(db, id, new Date());
    const row = await candidateRow(db, id);
    expect(row).toMatchObject({ sessionHash: null });
    expect(row.cancelledAt).not.toBeNull();
    expect(await candidateFromSession(db, cookie)).toBeUndefined();
  });
});
