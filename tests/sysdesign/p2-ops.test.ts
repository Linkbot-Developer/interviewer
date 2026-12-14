import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// next/server's after() only works inside a request; tests capture the callbacks and run them by hand.
const afterState = vi.hoisted(() => ({ callbacks: [] as Array<() => unknown>, throws: false }));
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (fn: () => unknown) => {
      if (afterState.throws) throw new Error("after() was called outside a request scope");
      afterState.callbacks.push(fn);
    },
  };
});

// A cookie jar and a redirect that throws, standing in for the Next request scope.
const jar = vi.hoisted(() => ({ map: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.map.has(name) ? { name, value: jar.map.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.map.set(name, value),
    delete: (name: string) => void jar.map.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

// Lets one test make the sweep step hang or fail, to prove the time budget and step isolation.
const hooks = vi.hoisted(() => ({ sweep: null as null | (() => Promise<number>) }));
vi.mock("@/lib/interview/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/interview/session")>();
  return { ...actual, sweepStale: (...args: Parameters<typeof actual.sweepStale>) => (hooks.sweep ? hooks.sweep() : actual.sweepStale(...args)) };
});

import { candidatePseudonym } from "@/lib/audit";
import { authenticate, requireRecruiter, startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { auditLog, calendarEvents, candidates, integrityEvents, jobs, rateLimits } from "@/lib/db/schema";
import { effectiveNoticeVersion } from "@/lib/processors";
import { templateGuide } from "@/lib/guide/mock";
import { summarizeIntegrity } from "@/lib/integrity";
import { consumeInvite, createInvite, sessionCookieValue, CANDIDATE_COOKIE } from "@/lib/invite";
import { initialState } from "@/lib/interview/state";
import { CANDIDATE_BUDGET_MS, MAINTENANCE_WINDOW_MS, maybeRunMaintenance, triggerMaintenance } from "@/lib/maintenance-trigger";
import { CALENDARS, cancelInvitations, invitationText, retryCancellations } from "@/lib/meetings/calendar";
import { adjustInvite } from "@/app/dashboard/invites/actions";
import { POST as startPost } from "@/app/api/interview/start/route";
import { POST as eventsPost } from "@/app/api/interview/events/route";
import { POST as adjustmentPost } from "@/app/api/interview/adjustment/route";
import { POST as heartbeatPost } from "@/app/api/interview/heartbeat/route";
import { POST as endPost } from "@/app/api/interview/end/route";
import { GET as healthGet } from "@/app/api/health/route";

const ENV_EMAIL = "boss@example.com";
const ENV_PASSWORD = "bootstrap-password-1";
let db: Db;

const saltHash = (pw: string) => {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(pw, salt, 64).toString("hex")}`;
};

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-p2-ops-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
  process.env.SESSION_SECRET = "x".repeat(40);
  process.env.ALLOW_DEMO_MODE = "true";
  delete process.env.ANTHROPIC_API_KEY;
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
  const now = new Date();
  const input = { title: "Finance Lead", description: "Billing and reconciliation.", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: now, updatedAt: now });
});

beforeEach(async () => {
  jar.map.clear();
  afterState.callbacks = [];
  afterState.throws = false;
  hooks.sweep = null;
  await db.delete(rateLimits);
});

afterEach(() => {
  vi.restoreAllMocks();
});

let seq = 0;
const email = () => `person${++seq}@example.com`;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function invite(extra: Partial<Parameters<typeof createInvite>[1]> = {}) {
  return createInvite(db, { jobId: "job1", name: "Sam Lee", email: email(), ttlDays: 7, retentionDays: 30, ...extra });
}

async function startedCandidate(opts: { lastSeen?: Date } = {}) {
  const { candidate, token } = await invite();
  const res = await consumeInvite(db, token, { mode: "voice", state: initialState() });
  if (!res.ok) throw new Error("could not start");
  if (opts.lastSeen) await db.update(candidates).set({ lastSeenAt: opts.lastSeen }).where(eq(candidates.id, candidate.id));
  jar.map.set(CANDIDATE_COOKIE, sessionCookieValue(candidate.id, res.sessionKey));
  return { id: candidate.id, token, sessionKey: res.sessionKey };
}

const row = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;
const lease = (scope: string) => db.select().from(rateLimits).where(eq(rateLimits.key, `maintenance:lease:${scope}`));

/** A started interview nobody has touched for 10 minutes, and an invite past its deletion date. */
async function seedWork() {
  const stale = await startedCandidate({ lastSeen: new Date(Date.now() - 10 * 60_000) });
  const { candidate: expired } = await createInvite(db, { jobId: "job1", name: "Old Invite", email: email(), ttlDays: 1, retentionDays: 1, now: new Date(Date.now() - 10 * DAY) });
  const oldKey = `old:${seq}`;
  await db.insert(rateLimits).values({ key: oldKey, count: 3, resetAt: new Date(Date.now() - HOUR) });
  return { staleId: stale.id, expiredId: expired.id, oldKey };
}

describe("maintenance trigger", () => {
  it("runs the candidate-side cheap steps only: closes stale interviews and prunes limiter rows", async () => {
    const w = await seedWork();
    expect(await maybeRunMaintenance(db, "candidate")).toBe(true);
    expect((await row(w.staleId)).status).toBe("completed");
    expect(await db.select().from(rateLimits).where(eq(rateLimits.key, w.oldKey))).toHaveLength(0);
    // Retention purge and report retries are for recruiter traffic, not candidate traffic.
    expect((await row(w.expiredId)).deletedAt).toBeNull();
  });

  it("runs the purge from recruiter traffic", async () => {
    const w = await seedWork();
    expect(await maybeRunMaintenance(db, "recruiter")).toBe(true);
    expect((await row(w.expiredId)).deletedAt).not.toBeNull();
    // ...and leaves live interviews to the candidate side.
    expect((await row(w.staleId)).status).toBe("started");
  });

  it("ten concurrent calls give exactly one run", async () => {
    const w = await seedWork();
    const before = (await db.select().from(auditLog)).filter((r) => r.action === "retention_purge").length;
    const results = await Promise.all(Array.from({ length: 10 }, () => maybeRunMaintenance(db, "recruiter")));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await row(w.expiredId)).deletedAt).not.toBeNull();
    const purges = (await db.select().from(auditLog)).filter((r) => r.action === "retention_purge");
    expect(purges.length - before).toBe(1);
  });

  it("ten concurrent candidate-side calls give exactly one run", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => maybeRunMaintenance(db, "candidate")));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("runs again only once the window has passed, and the two sides hold separate leases", async () => {
    const now = new Date();
    expect(await maybeRunMaintenance(db, "candidate", { now })).toBe(true);
    expect(await maybeRunMaintenance(db, "candidate", { now: new Date(now.getTime() + MAINTENANCE_WINDOW_MS - 1) })).toBe(false);
    expect(await maybeRunMaintenance(db, "recruiter", { now })).toBe(true);
    expect(await maybeRunMaintenance(db, "candidate", { now: new Date(now.getTime() + MAINTENANCE_WINDOW_MS + 1) })).toBe(true);
    expect(await lease("candidate")).toHaveLength(1);
    expect(MAINTENANCE_WINDOW_MS).toBe(5 * 60_000);
  });

  it("detects a held lease with a read, not a write", async () => {
    await maybeRunMaintenance(db, "candidate");
    const writes = vi.spyOn(db, "insert");
    expect(await maybeRunMaintenance(db, "candidate")).toBe(false);
    expect(writes).not.toHaveBeenCalled();
  });

  it("never throws, even when the database fails", async () => {
    const broken = new Proxy({}, { get: () => () => { throw new Error("database is down"); } }) as unknown as Db;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(maybeRunMaintenance(broken, "candidate")).resolves.toBe(false);
    await expect(maybeRunMaintenance(broken, "recruiter")).resolves.toBe(false);
  });

  it("a failing step does not stop the others", async () => {
    const w = await seedWork();
    hooks.sweep = async () => {
      throw new Error("sweep exploded");
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await maybeRunMaintenance(db, "candidate")).toBe(true);
    expect(await db.select().from(rateLimits).where(eq(rateLimits.key, w.oldKey))).toHaveLength(0); // prune still ran
  });

  it("stops waiting at the time budget and skips the steps after a hung one", async () => {
    const w = await seedWork();
    hooks.sweep = () => new Promise<number>(() => {}); // never settles
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t0 = Date.now();
    expect(await maybeRunMaintenance(db, "candidate", { budgetMs: 80 })).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(await db.select().from(rateLimits).where(eq(rateLimits.key, w.oldKey))).toHaveLength(1); // prune skipped
    expect(CANDIDATE_BUDGET_MS).toBe(20_000);
  });

  it("measures: the candidate-side run over 300 open interviews stays far inside the budget", async () => {
    const now = Date.now();
    await db.insert(candidates).values(
      Array.from({ length: 300 }, (_, i) => ({
        id: `bulk${i}`,
        jobId: "job1",
        name: "Bulk",
        email: `bulk${i}@example.com`,
        tokenHash: `bulkhash${i}`,
        tokenExpiresAt: new Date(now + DAY),
        status: "started" as const,
        startedAt: new Date(now - 60_000),
        lastSeenAt: new Date(now - 5_000),
        createdAt: new Date(now),
      })),
    );
    const t0 = performance.now();
    await maybeRunMaintenance(db, "candidate");
    const ms = Math.round(performance.now() - t0);
    console.log(`[p2-ops] candidate-side maintenance over 300 open interviews: ${ms} ms`);
    expect(ms).toBeLessThan(CANDIDATE_BUDGET_MS / 2);
    await db.update(candidates).set({ status: "completed" }).where(eq(candidates.name, "Bulk"));
  });

  it("triggerMaintenance only schedules work after the response, and tolerates being outside a request", async () => {
    triggerMaintenance("candidate");
    expect(afterState.callbacks).toHaveLength(1);
    expect(await lease("candidate")).toHaveLength(0); // nothing ran yet
    await afterState.callbacks[0]!();
    expect(await lease("candidate")).toHaveLength(1);
    afterState.throws = true;
    expect(() => triggerMaintenance("recruiter")).not.toThrow();
  });

  it("an error inside the scheduled callback is logged, not thrown", async () => {
    triggerMaintenance("candidate");
    vi.spyOn(db, "select").mockImplementation(() => {
      throw new Error("boom");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(Promise.resolve(afterState.callbacks[0]!())).resolves.toBeUndefined();
  });
});

describe("maintenance hooks", () => {
  it("heartbeat, end and health each schedule one candidate-side run and still answer", async () => {
    await startedCandidate();
    expect((await heartbeatPost()).status).toBe(200);
    expect(afterState.callbacks).toHaveLength(1);

    afterState.callbacks = [];
    expect((await healthGet()).status).toBe(200);
    expect(afterState.callbacks).toHaveLength(1);

    // finalize() schedules its own report job with after(), so end has that one too.
    afterState.callbacks = [];
    await db.delete(rateLimits);
    expect((await endPost()).status).toBe(200);
    expect(afterState.callbacks.length).toBeGreaterThanOrEqual(1);
    expect(await lease("candidate")).toHaveLength(0);
    for (const cb of afterState.callbacks) await cb();
    expect(await lease("candidate")).toHaveLength(1);
  });

  it("the responses do not depend on after() working", async () => {
    await startedCandidate();
    afterState.throws = true;
    expect((await heartbeatPost()).status).toBe(200);
    expect((await healthGet()).status).toBe(200);
    expect((await endPost()).status).toBe(200);
  });

  it("requireRecruiter schedules a recruiter-side run and is not affected by it", async () => {
    const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
    await startSession(who!.email, who!.userId);
    afterState.callbacks = [];
    expect((await requireRecruiter()).email).toBe(ENV_EMAIL);
    expect(afterState.callbacks).toHaveLength(1);
    await afterState.callbacks[0]!();
    expect(await lease("recruiter")).toHaveLength(1);
    expect(await lease("candidate")).toHaveLength(0);
    afterState.throws = true;
    expect((await requireRecruiter()).email).toBe(ENV_EMAIL);
  });

  it("a signed-out visitor does not trigger maintenance", async () => {
    await expect(requireRecruiter()).rejects.toThrow("REDIRECT:/login");
    expect(afterState.callbacks).toHaveLength(0);
  });
});

describe("start route: notice version echo", () => {
  const post = (token: string, extra: Record<string, unknown> = {}) =>
    startPost(new Request("http://localhost/api/interview/start", { method: "POST", body: JSON.stringify({ token, consent: true, mode: "voice", ...extra }) }));

  it("answers 409 with the exact message for a different version and consumes nothing", async () => {
    const { candidate, token } = await invite();
    const res = await post(token, { noticeVersion: "1999-01-01" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The notice has changed. Reload the page and read it again." });
    const after = await row(candidate.id);
    expect(after.tokenConsumedAt).toBeNull();
    expect(after.status).toBe("invited");
    expect(jar.map.has(CANDIDATE_COOKIE)).toBe(false);
    expect(await db.select().from(rateLimits)).toHaveLength(0); // a stale page is not a failed guess
    // fix1-ops (critic M4): the version a page echoes back is the effective one (constant + hash of the processor list)
    expect((await post(token, { noticeVersion: effectiveNoticeVersion() })).status).toBe(200); // the same link still works
  });

  it("accepts the current version and records it", async () => {
    const { candidate, token } = await invite();
    expect((await post(token, { noticeVersion: effectiveNoticeVersion() })).status).toBe(200);
    expect((await row(candidate.id)).noticeVersion).toBe(effectiveNoticeVersion());
  });

  it("refuses a request without a version (round-7 re-check B1): consent is never stored against a notice the candidate did not see", async () => {
    const { token, candidate } = await invite();
    expect((await post(token)).status).toBe(400);
    expect((await db.select().from(candidates).where(eq(candidates.id, candidate.id)))[0]!.tokenConsumedAt).toBeNull();
  });

  it("rejects a version that is not a short string", async () => {
    const { token } = await invite();
    expect((await post(token, { noticeVersion: 5 })).status).toBe(400);
    expect((await post(token, { noticeVersion: "x".repeat(200) })).status).toBe(400);
  });
});

describe("integrity events: typed text is a count only", () => {
  const send = (body: Record<string, unknown>) => eventsPost(new Request("http://localhost/api/interview/events", { method: "POST", body: JSON.stringify(body) }));
  const events = (id: string) => db.select().from(integrityEvents).where(eq(integrityEvents.candidateId, id));

  it("stores no characters even when the client sends them", async () => {
    const c = await startedCandidate();
    expect((await send({ type: "typed_text", detail: "my bank pin is 4921" })).status).toBe(200);
    const stored = await events(c.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.detail).toBe("19 characters typed");
    expect(JSON.stringify(await db.select().from(integrityEvents))).not.toMatch(/bank pin|4921/);
  });

  it("takes an explicit count from an updated client, and the count wins over text", async () => {
    const c = await startedCandidate();
    await send({ type: "typed_text", count: 42 });
    await send({ type: "typed_text", count: 1, detail: "ignored text" });
    expect((await events(c.id)).map((e) => e.detail)).toEqual(["42 characters typed", "1 character typed"]);
  });

  it("ignores empty and invalid counts, and leaves other event details alone", async () => {
    const c = await startedCandidate();
    await send({ type: "typed_text", count: 0 });
    await send({ type: "typed_text" });
    expect((await send({ type: "typed_text", count: -3 })).status).toBe(400);
    expect((await send({ type: "typed_text", count: 5000 })).status).toBe(400);
    await send({ type: "tab_hidden", detail: "away for 12s" });
    expect((await events(c.id)).map((e) => [e.type, e.detail])).toEqual([["tab_hidden", "away for 12s"]]);
  });

  it("summarises new rows as a count the page can render, and still reads old rows", () => {
    const fresh = summarizeIntegrity([
      { type: "typed_text", detail: "42 characters typed" },
      { type: "typed_text", detail: "1 character typed" },
    ]);
    expect(fresh.typedCharacters).toBe(43);
    expect(fresh.typedText).toBe("43 characters typed");

    const legacy = summarizeIntegrity([{ type: "typed_text", detail: "hello" }, { type: "typed_text", detail: " world" }]);
    expect(legacy.typedCharacters).toBe(11);
    expect(legacy.typedText).toBe("hello world");

    const mixed = summarizeIntegrity([{ type: "typed_text", detail: "hi" }, { type: "typed_text", detail: "10 characters typed" }]);
    expect(mixed.typedCharacters).toBe(12);
    expect(mixed.typedText).toBe("hi (and 10 characters typed)");

    expect(summarizeIntegrity([]).typedText).toBe("");
    expect(summarizeIntegrity([{ type: "tab_hidden", detail: "away for 7s" }]).awaySeconds).toBe(7);
  });
});

describe("adjustment request from the lobby", () => {
  it("is audited by its action code alone: no detail about what was asked", async () => {
    const { candidate, token } = await invite();
    const res = await adjustmentPost(new Request("http://localhost/api/interview/adjustment", { method: "POST", body: JSON.stringify({ token }) }));
    expect(res.status).toBe(200);
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.candidateId, candidate.id), eq(auditLog.action, "adjustment_requested")));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: "candidate", jobId: "job1", detail: null });
    expect((await row(candidate.id)).adjustmentRequestedAt).not.toBeNull();
    // asking again does not write a second row
    await adjustmentPost(new Request("http://localhost/api/interview/adjustment", { method: "POST", body: JSON.stringify({ token }) }));
    expect(await db.select().from(auditLog).where(and(eq(auditLog.candidateId, candidate.id), eq(auditLog.action, "adjustment_requested")))).toHaveLength(1);
  });
});

describe("calendar cancellation after erasure", () => {
  async function candidateWithEvent(provider: "lark" | "google" | "microsoft" = "lark") {
    const { candidate } = await invite();
    await db.insert(calendarEvents).values({ id: `ev_${candidate.id}`, candidateId: candidate.id, provider, eventId: "e1", calendarId: "c1", startsAt: new Date(), endsAt: new Date(Date.now() + HOUR), timeZone: "UTC", createdAt: new Date() });
    return candidate;
  }
  const auditFor = (id: string) => db.select().from(auditLog).where(eq(auditLog.candidateId, id));

  it("writes the cancellation under the candidate's pseudonym, never the plain id", async () => {
    const c = await candidateWithEvent();
    vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    expect(await cancelInvitations(db, c.id, "recruiter@example.com")).toBe(0);
    expect(await auditFor(c.id)).toHaveLength(0);
    const rows = await auditFor(candidatePseudonym(c.id));
    expect(rows.map((r) => [r.action, r.detail, r.actor])).toEqual([["calendar_invite_cancelled", null, "recruiter@example.com"]]); // no detail, like the rows erasure rewrote
  });

  it("does the same for the first failure and for the retry that follows an erasure", async () => {
    const c = await candidateWithEvent();
    const cancel = vi.spyOn(CALENDARS.lark, "cancel").mockRejectedValue(new Error("provider is down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await cancelInvitations(db, c.id, "recruiter@example.com")).toBe(1);
    expect((await auditFor(candidatePseudonym(c.id))).map((r) => r.action)).toEqual(["calendar_invite_failed"]);
    cancel.mockResolvedValue(undefined);
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, c.id));
    expect(await retryCancellations(db)).toBeGreaterThanOrEqual(1);
    expect((await auditFor(candidatePseudonym(c.id))).map((r) => r.action)).toEqual(["calendar_invite_failed", "calendar_invite_cancelled"]);
    expect(await auditFor(c.id)).toHaveLength(0);
  });
});

describe("invitation wording", () => {
  const base = { agencyName: "Acme Staffing", jobTitle: "Finance Lead", link: "https://example.com/i/TOKEN", minutes: 45 };

  // Section I of .mission/uiux/artifacts/legal/approved-wording.md, rev 3 (the file's newest revision line).
  const AI_TITLE = "AI interview: Finance Lead (Acme Staffing)";
  const HUMAN_TITLE = "Interview with Acme Staffing: Finance Lead";
  const AI_BODY = [
    "Your interview for Finance Lead with Acme Staffing.",
    "At the time below, open your private link on the device you will use. You need a microphone. The interview takes about 45 minutes:",
    "https://example.com/i/TOKEN",
    "",
    "The interview is led by an AI interviewer. Before it starts, you will see how it works and what happens to your answers, and you decide whether to go ahead. A person at the agency makes every decision. The link is personal and starts one interview. Please do not share it.",
  ].join("\n");

  it("AI interview: title and body equal the approved text", () => {
    const t = invitationText({ ...base, invite: { kind: "ai" } });
    expect(t.title).toBe(AI_TITLE);
    expect(t.description).toBe(AI_BODY);
    expect(t.description).not.toContain("works once");
    expect(t.joinUrl).toBe(base.link);
  });

  it("human-led: new title, body unchanged", () => {
    const t = invitationText({ ...base, invite: { kind: "meeting", providerLabel: "Google Meet", meetingUrl: "https://meet.example.com/abc" } });
    expect(t.title).toBe(HUMAN_TITLE);
    expect(t.description).toBe(
      [
        "Your interview for Finance Lead with Acme Staffing, held on Google Meet with a member of our team.",
        "",
        "Before the meeting, please open this private link. It explains how the meeting transcript would be used and lets you agree or decline:",
        "https://example.com/i/TOKEN",
        "",
        "Join the meeting:",
        "https://meet.example.com/abc",
        "",
        "A person makes every decision. Declining does not cancel your interview.",
      ].join("\n"),
    );
  });

  it("matches section I of the approved-wording file while that file is present", () => {
    const file = path.resolve(import.meta.dirname, "../../.mission/uiux/artifacts/legal/approved-wording.md");
    if (!existsSync(file)) return;
    const text = readFileSync(file, "utf8");
    const section = text.slice(text.indexOf("## I. Calendar invitation"), text.indexOf("## J."));
    expect(section).toContain("`AI interview: {jobTitle} ({agency})`");
    expect(section).toContain("`Interview with {agency}: {jobTitle}`");
    for (const line of AI_BODY.split("\n").filter(Boolean)) {
      const wanted = line.replace("Finance Lead", "{jobTitle}").replace("Acme Staffing", "{agency}").replace("about 45", "about {N}").replace("https://example.com/i/TOKEN", "{link}");
      expect(section, wanted).toContain(wanted);
    }
  });
});

describe("invites: adjust an unused one", () => {
  const fd = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };
  async function signIn() {
    const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
    await startSession(who!.email, who!.userId);
  }
  const auditFor = (id: string) => db.select().from(auditLog).where(and(eq(auditLog.candidateId, id), eq(auditLog.action, "invite_adjusted")));

  it("changes extra time and typed answers on an unstarted invite, and audits with no detail", async () => {
    await signIn();
    const { candidate } = await invite();
    const res = await adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: "150", allowText: "true" }));
    expect(res).toMatchObject({ ok: true, calendarNeedsResend: false });
    expect(await row(candidate.id)).toMatchObject({ timeFactor: 150, allowText: true });
    const rows = await auditFor(candidate.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: ENV_EMAIL, jobId: "job1", detail: null });
    // and back again
    await adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: "100", allowText: "false" }));
    expect(await row(candidate.id)).toMatchObject({ timeFactor: 100, allowText: false });
    expect((await auditFor(candidate.id)).every((r) => r.detail === null)).toBe(true);
  });

  // fix1-ops (code M3): a missing field used to mean "off"; it now leaves the setting alone, so only an explicit "false" turns it off.
  it("leaves typed answers as they are when the field is absent, turns them off on an explicit false, and accepts the checkbox value on", async () => {
    await signIn();
    const { candidate } = await invite({ allowText: true });
    await adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: "125" }));
    expect((await row(candidate.id)).allowText).toBe(true);
    await adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: "125", allowText: "false" }));
    expect((await row(candidate.id)).allowText).toBe(false);
    await adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: "125", allowText: "on" }));
    expect((await row(candidate.id)).allowText).toBe(true);
  });

  it("refuses a time allowance that is not on the list", async () => {
    await signIn();
    const { candidate } = await invite();
    for (const bad of ["130", "0", "-100", "abc", ""]) expect(await adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: bad }))).toMatchObject({ ok: false });
    expect((await row(candidate.id)).timeFactor).toBe(100);
    expect(await auditFor(candidate.id)).toHaveLength(0);
  });

  it("refuses a started, a completed, a deleted and a meeting invite, and an unknown one", async () => {
    await signIn();
    const s = await startedCandidate();
    expect(await adjustInvite(null, fd({ candidateId: s.id, timeFactor: "150" }))).toMatchObject({ ok: false, error: expect.stringMatching(/already started/i) });
    expect((await row(s.id)).timeFactor).toBe(100);

    const done = await invite();
    await db.update(candidates).set({ status: "completed" }).where(eq(candidates.id, done.candidate.id));
    expect(await adjustInvite(null, fd({ candidateId: done.candidate.id, timeFactor: "150" }))).toMatchObject({ ok: false });

    const del = await invite();
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, del.candidate.id));
    expect(await adjustInvite(null, fd({ candidateId: del.candidate.id, timeFactor: "150" }))).toMatchObject({ ok: false, error: expect.stringMatching(/not found/i) });

    const meeting = await invite({ meeting: { provider: "zoom", ref: null, at: null } });
    expect(await adjustInvite(null, fd({ candidateId: meeting.candidate.id, timeFactor: "150" }))).toMatchObject({ ok: false, error: expect.stringMatching(/meeting/i) });

    expect(await adjustInvite(null, fd({ candidateId: "nope", timeFactor: "150" }))).toMatchObject({ ok: false, error: expect.stringMatching(/not found/i) });
    for (const id of [s.id, done.candidate.id, del.candidate.id, meeting.candidate.id]) expect(await auditFor(id)).toHaveLength(0);
  });

  it("does not change an invite whose link has been used", async () => {
    await signIn();
    const { candidate, token } = await invite();
    await consumeInvite(db, token, { mode: "voice", state: initialState() });
    expect(await adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: "200", allowText: "true" }))).toMatchObject({ ok: false });
    expect(await row(candidate.id)).toMatchObject({ timeFactor: 100, allowText: false });
  });

  it("tells the caller when a calendar invitation still shows the old length", async () => {
    await signIn();
    const { candidate } = await invite();
    await db.insert(calendarEvents).values({ id: `ev_${candidate.id}`, candidateId: candidate.id, provider: "google", eventId: "e", calendarId: "c", startsAt: new Date(), endsAt: new Date(Date.now() + HOUR), timeZone: "UTC", createdAt: new Date() });
    expect(await adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: "150" }))).toMatchObject({ ok: true, calendarNeedsResend: true });
  });

  it("is for signed-in recruiters only", async () => {
    const { candidate } = await invite();
    await expect(adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: "150" }))).rejects.toThrow("REDIRECT:/login");
    expect((await row(candidate.id)).timeFactor).toBe(100);
  });
});

describe("invites: duplicate email warning", () => {
  it("returns the ids of live invites on the same job with the same email, any case, and still creates", async () => {
    const first = await createInvite(db, { jobId: "job1", name: "A", email: "Dup.Person@Example.com", ttlDays: 7 });
    expect(first.duplicateOf).toEqual([]);
    const second = await createInvite(db, { jobId: "job1", name: "A again", email: " dup.person@example.com ", ttlDays: 7 });
    expect(second.duplicateOf).toEqual([first.candidate.id]);
    expect(second.candidate.id).not.toBe(first.candidate.id);
    expect(await row(second.candidate.id)).toBeDefined();
    const third = await createInvite(db, { jobId: "job1", name: "A third", email: "DUP.PERSON@EXAMPLE.COM", ttlDays: 7 });
    expect([...third.duplicateOf].sort()).toEqual([first.candidate.id, second.candidate.id].sort());
  });

  it("ignores other jobs and deleted candidates", async () => {
    const now = new Date();
    const input = { title: "Other", description: "Other role.", seniority: "Senior", lengthMinutes: 30 };
    await db.insert(jobs).values({ id: "job2", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: now, updatedAt: now }).onConflictDoNothing();
    const a = await createInvite(db, { jobId: "job2", name: "A", email: "solo@example.com", ttlDays: 7 });
    expect((await createInvite(db, { jobId: "job1", name: "A", email: "solo@example.com", ttlDays: 7 })).duplicateOf).toEqual([]);
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, a.candidate.id));
    expect((await createInvite(db, { jobId: "job2", name: "A", email: "solo@example.com", ttlDays: 7 })).duplicateOf).toEqual([]);
  });
});

describe("audit details carry no score or adjustment value", () => {
  // src/app/dashboard/actions.ts belongs to p2-review (it holds setReviewerScore and the invite audit),
  // so it is not scanned here.
  const SKIP = new Set(["src/app/dashboard/actions.ts"]);
  const FORBIDDEN = /score|timeFactor|time_factor|extra time|allowText|typed answers? (?:allowed|disallowed)/i;

  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = path.join(dir, n);
      return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(p) ? [p] : [];
    });

  /** Text of every `audit(` call: from the call to its matching close parenthesis. */
  function auditCalls(source: string): string[] {
    const calls: string[] = [];
    const re = /\baudit\(/g;
    for (let m = re.exec(source); m; m = re.exec(source)) {
      let depth = 0;
      let i = m.index + m[0].length - 1;
      for (; i < source.length; i++) {
        if (source[i] === "(") depth++;
        else if (source[i] === ")" && --depth === 0) break;
      }
      calls.push(source.slice(m.index, i + 1));
    }
    return calls;
  }
  const badDetail = (call: string) => {
    const at = call.indexOf("detail:");
    return at >= 0 && FORBIDDEN.test(call.slice(at));
  };

  it("the scanner flags a bad call and passes a clean one", () => {
    expect(badDetail('audit(db, { actor: a, action: "x", detail: `extra time: ${n}%` })')).toBe(true);
    expect(badDetail('audit(db, { actor: a, action: "x", detail: `score ${s}` })')).toBe(true);
    expect(badDetail('audit(db, { actor: a, action: "x", detail: "typed answers allowed" })')).toBe(true);
    expect(badDetail('audit(db, { actor: a, action: "invite_adjusted", candidateId: id })')).toBe(false);
    expect(badDetail('audit(db, { actor: a, action: "x", detail: provider })')).toBe(false);
  });

  it("no sysdesign-owned audit call puts such a value in its detail", () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const offenders: string[] = [];
    let seen = 0;
    for (const file of walk(path.join(root, "src"))) {
      const rel = path.relative(root, file);
      if (SKIP.has(rel)) continue;
      for (const call of auditCalls(readFileSync(file, "utf8"))) {
        if (call.includes("db: Db")) continue; // the definition in audit.ts
        seen++;
        if (badDetail(call)) offenders.push(`${rel}: ${call.slice(0, 120)}`);
      }
    }
    expect(seen).toBeGreaterThan(10);
    expect(offenders).toEqual([]);
  });
});
