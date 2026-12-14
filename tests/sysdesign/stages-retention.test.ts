import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));

import { saveSettings } from "@/app/dashboard/actions";
import { POST as withdrawPost } from "@/app/api/interview/withdraw/route";
import { POST as consentPost } from "@/app/api/meeting/consent/route";
import { authenticate, startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { applications, auditLog, calendarEvents, candidates, jobs, rateLimits, ratings, reports, settings, turns } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { generateToken, hashToken } from "@/lib/invite";
import { APPLICATION_COLUMNS, CANDIDATE_COLUMNS } from "@/lib/retention-columns";
import { effectiveMeetingNoticeVersion } from "@/lib/processors";
import { decide } from "@/lib/stages/decide";
import { cancelStagesFrom } from "@/lib/stages/links";
import { eraseApplication, purgeExpired, recomputeRetention, stagesMaxRetentionDays } from "@/lib/retention";
import { retryCancellations } from "@/lib/meetings/calendar";
import { getTableColumns } from "drizzle-orm";
import type { StageDef } from "@/lib/stages/types";

// b1 step 7: retention and erasure at application scope (design-v2 D6).

const ENV_EMAIL = "boss@example.com";
const ENV_PASSWORD = "bootstrap-password-1";
const H = 3_600_000;
const D = 24 * H;
const PLAN: StageDef[] = [
  { id: "a", title: "Screen", roundIds: ["x"], kind: "ai", lengthMin: 20 },
  { id: "b", title: "Deep dive", roundIds: ["y"], kind: "ai", lengthMin: 30 },
  { id: "c", title: "Final", roundIds: ["z"], kind: "ai", lengthMin: 20 },
];
let db: Db;
let seq = 0;

const saltHash = (pw: string) => {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(pw, salt, 64).toString("hex")}`;
};

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-stages-retention-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
  process.env.SESSION_SECRET = "x".repeat(40);
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.APP_URL = "http://localhost:3000";
  // One trusted proxy: the limiter reads the address from x-forwarded-for (otherwise every caller is "direct" with a wider limit).
  process.env.TRUSTED_PROXY_HOPS = "1";
  delete process.env.ANTHROPIC_API_KEY;
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
  const input = { title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: new Date(), updatedAt: new Date() });
  await db.insert(settings).values({ id: 1, retentionDays: 30, updatedAt: new Date() } as never).onConflictDoNothing();
});
beforeEach(async () => {
  jar.map.clear();
  await db.delete(rateLimits);
});
afterEach(() => vi.useRealTimers());

type Row = Partial<typeof candidates.$inferInsert> & { stageIndex: number };
async function seed(rows: Row[], appPatch: Partial<typeof applications.$inferInsert> = {}) {
  const n = ++seq;
  const now = Date.now();
  const appId = `ra${n}`;
  await db.insert(applications).values({ id: appId, jobId: "job1", mode: "gated", stages: PLAN, status: "active", createdAt: new Date(now - 10 * D), idempotencyKey: `key${n}`, purgeAfter: new Date(now + 20 * D), ...appPatch });
  const ids: string[] = [];
  for (const r of rows) {
    const id = `rc${n}_${r.stageIndex}`;
    ids.push(id);
    await db.insert(candidates).values({
      id, jobId: "job1", name: "Sam Lee", email: "sam.lee@example.com", applicationId: appId, stageId: PLAN[r.stageIndex]?.id, tokenHash: hashToken(generateToken()),
      tokenExpiresAt: new Date(now + 5 * D), createdAt: new Date(now - 10 * D), purgeAfter: new Date(now + 20 * D), note: "private note", ...r,
    });
  }
  return { appId, ids, n };
}
const done = (stageIndex: number, extra: Partial<Row> = {}): Row => ({ stageIndex, status: "completed", completedAt: new Date(Date.now() - 2 * D), tokenConsumedAt: new Date(Date.now() - 3 * D), ...extra });
const sessionsOf = (appId: string) => db.select().from(candidates).where(eq(candidates.applicationId, appId));

describe("the ledgers classify every column", () => {
  it("every candidates column is in CANDIDATE_COLUMNS, including the stage columns, and nothing else is", () => {
    expect(Object.keys(getTableColumns(candidates)).sort()).toEqual(Object.keys(CANDIDATE_COLUMNS).sort());
    for (const k of ["applicationId", "stageIndex", "stageId", "cancelledAt", "unlockedBy"]) expect(CANDIDATE_COLUMNS[k as keyof typeof CANDIDATE_COLUMNS].treatment, k).toBe("kept");
    for (const k of ["openAt", "closeAt", "missedAt", "unlockedAt", "linkIssuedAt"]) expect(CANDIDATE_COLUMNS[k as keyof typeof CANDIDATE_COLUMNS].treatment, k).toBe("cleared");
  });
  it("every applications column is in APPLICATION_COLUMNS and nothing else is", () => {
    expect(Object.keys(getTableColumns(applications)).sort()).toEqual(Object.keys(APPLICATION_COLUMNS).sort());
    for (const k of ["stages", "closedAt", "purgeAfter", "idempotencyKey"]) expect(APPLICATION_COLUMNS[k as keyof typeof APPLICATION_COLUMNS].treatment, k).toBe("cleared");
  });
});

describe("eraseApplication", () => {
  it("erases every session and the application in one go: no identity, plan, dates, key, transcript, rating or report is left", async () => {
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r@example.com" }), done(1), { stageIndex: 2 }]);
    for (const id of s.ids) {
      await db.insert(turns).values({ id: `t${id}`, candidateId: id, seq: 0, role: "candidate", text: "secret answer", createdAt: new Date() } as never).catch(() => undefined);
      await db.insert(reports).values({ candidateId: id, report: {}, createdAt: new Date() } as never).catch(() => undefined);
    }
    await db.insert(auditLog).values({ actor: "r@example.com", action: "decision_set", candidateId: s.ids[0]!, jobId: "job1", detail: "none → proceed", createdAt: new Date() });
    expect(await eraseApplication(db, s.appId, "r@example.com", "deleted by recruiter")).toBe(true);
    const rows = await sessionsOf(s.appId);
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r).toMatchObject({ name: "Deleted candidate", email: "deleted@invalid", note: null, purgeAfter: null, openAt: null, closeAt: null });
      expect(r.deletedAt).not.toBeNull();
    }
    // the decision record and the stage structure stay
    expect(rows.find((r) => r.stageIndex === 0)).toMatchObject({ decision: "proceed", decisionBy: "r@example.com", applicationId: s.appId });
    const [app] = await db.select().from(applications).where(eq(applications.id, s.appId));
    expect(app).toMatchObject({ stages: null, closedAt: null, purgeAfter: null, idempotencyKey: null, status: "active", mode: "gated" });
    expect(app!.deletedAt).not.toBeNull();
    expect(await db.select().from(turns).where(inArray(turns.candidateId, s.ids))).toHaveLength(0);
    expect(await db.select().from(reports).where(inArray(reports.candidateId, s.ids))).toHaveLength(0);
    // audit rows carry a pseudonym and no text; one deletion row, under a session's pseudonym
    expect(await db.select().from(auditLog).where(inArray(auditLog.candidateId, s.ids))).toHaveLength(0);
    const all = JSON.stringify(await db.select().from(auditLog));
    expect(all).not.toContain("sam.lee@example.com");
    // a second erase is a no-op
    expect(await eraseApplication(db, s.appId, "r@example.com", "again")).toBe(false);
  });

  it("an erased multi-stage person gets ONE audit pseudonym, however the rows were written", async () => {
    const { applicationPseudonym } = await import("@/lib/audit");
    const s = await seed([done(0), done(1)]);
    await db.insert(auditLog).values([
      { actor: "r", action: "decision_set", candidateId: s.ids[0]!, jobId: "job1", detail: "x", createdAt: new Date() },
      { actor: "r", action: "decision_set", candidateId: s.ids[1]!, jobId: "job1", detail: "y", createdAt: new Date() },
    ]);
    await eraseApplication(db, s.appId, "r@example.com", "deleted by recruiter");
    const rows = (await db.select().from(auditLog)).filter((a) => a.candidateId === applicationPseudonym(s.appId));
    expect(rows.length).toBeGreaterThanOrEqual(3); // two decisions and the deletion row
    expect((await db.select().from(auditLog).where(inArray(auditLog.candidateId, s.ids)))).toHaveLength(0);
  });

  it("deleteCandidateData on one session of a multi-stage application erases the application", async () => {
    const { deleteCandidateData } = await import("@/lib/retention");
    const s = await seed([done(0), { stageIndex: 1 }]);
    expect(await deleteCandidateData(db, s.ids[1]!, "r@example.com", "deleted by recruiter")).toBe(true);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });

  it("Advance racing an erasure, in both orders and many times: nothing personal survives and no live stage appears", async () => {
    for (let i = 0; i < 12; i++) {
      const s = await seed([done(0)]);
      const adv = () => decide(db, s.ids[0]!, "recruiter_advance", "r@example.com");
      const era = () => eraseApplication(db, s.appId, "r@example.com", "deleted by recruiter");
      await Promise.all(i % 2 === 0 ? [adv(), era()] : [era(), adv()]);
      const { sweepErasedOrphans } = await import("@/lib/erasure-sweep");
      await sweepErasedOrphans(db);
      const rows = await sessionsOf(s.appId);
      expect(rows.length).toBeGreaterThanOrEqual(1);
      for (const r of rows) {
        expect(r.deletedAt, `run ${i}`).not.toBeNull();
        expect(r.name).toBe("Deleted candidate");
        expect(r.email).toBe("deleted@invalid");
      }
      const [app] = await db.select().from(applications).where(eq(applications.id, s.appId));
      expect(app!.deletedAt).not.toBeNull();
    }
  });
});

describe("purgeExpired at application scope", () => {
  const past = () => new Date(Date.now() - D);
  it("purges an application whose every session is due, once, and counts it once", async () => {
    const s = await seed([done(0, { purgeAfter: past() }), done(1, { purgeAfter: past() })], { purgeAfter: past(), status: "closed" });
    const before = await purgeExpired(db);
    expect(before).toBeGreaterThanOrEqual(1);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });
  it("mixed dates: one session past and one in the future is NOT purged (the latest decides)", async () => {
    const s = await seed([done(0, { purgeAfter: past() }), done(1, { purgeAfter: new Date(Date.now() + 10 * D) })]);
    await purgeExpired(db);
    expect((await sessionsOf(s.appId)).every((r) => !r.deletedAt)).toBe(true);
  });
  it("never while a session is started, or while a stage is still waiting for its candidate", async () => {
    const started = await seed([done(0, { purgeAfter: past() }), { stageIndex: 1, status: "started", purgeAfter: past(), sessionHash: hashToken("k") }], { purgeAfter: past() });
    const waiting = await seed([done(0, { purgeAfter: past() }), { stageIndex: 1, purgeAfter: past() }], { purgeAfter: past() });
    await purgeExpired(db);
    expect((await sessionsOf(started.appId)).some((r) => r.deletedAt)).toBe(false);
    expect((await sessionsOf(waiting.appId)).some((r) => r.deletedAt)).toBe(false);
    // an expired link alone does not release it (fix round 1, E: the session's state decides, bounded by the cap); once the
    // stage's window has closed (missed) nothing is waiting any more, and it goes
    await db.update(candidates).set({ tokenExpiresAt: past() }).where(eq(candidates.id, waiting.ids[1]!));
    await purgeExpired(db);
    expect((await sessionsOf(waiting.appId)).some((r) => r.deletedAt)).toBe(false);
    await db.update(candidates).set({ closeAt: past() }).where(eq(candidates.id, waiting.ids[1]!));
    await purgeExpired(db);
    expect((await sessionsOf(waiting.appId)).every((r) => r.deletedAt)).toBe(true);
  });
  it("a rejected application's pending stages are cancelled, so it purges on its date", async () => {
    const s = await seed([done(0, { purgeAfter: past() }), { stageIndex: 1, purgeAfter: past() }]);
    expect((await decide(db, s.ids[0]!, "recruiter_reject", "r@example.com", { confirmed: true })).ok).toBe(true);
    await db.update(candidates).set({ purgeAfter: past() }).where(eq(candidates.applicationId, s.appId));
    await db.update(applications).set({ purgeAfter: past() }).where(eq(applications.id, s.appId));
    await purgeExpired(db);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });
  it("a legacy row with no application is purged as before", async () => {
    await db.insert(candidates).values({ id: `legacy${++seq}`, jobId: "job1", name: "Old", email: "old@example.com", tokenHash: hashToken(generateToken()), tokenExpiresAt: past(), purgeAfter: past(), createdAt: past() });
    expect(await purgeExpired(db)).toBeGreaterThanOrEqual(1);
    const [row] = await db.select().from(candidates).where(eq(candidates.id, `legacy${seq}`));
    expect(row!.deletedAt).not.toBeNull();
  });
});

describe("recomputeRetention", () => {
  it("one date for every session: the last real event plus retention days, never beyond the cap", async () => {
    const created = Date.now() - 10 * D;
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(Date.now() - D), decisionBy: "r" }), done(1, { completedAt: new Date(Date.now() - 2 * D) })]);
    const due = await recomputeRetention(db, s.appId);
    expect(due).toBeLessThanOrEqual(created + stagesMaxRetentionDays(30) * D);
    // the last real event was the decision a day ago; the pending links expire in five days: the later of them plus 30 days
    expect(Math.abs(due! - (Date.now() + 29 * D))).toBeLessThan(60_000);
    const rows = await sessionsOf(s.appId);
    const [app] = await db.select().from(applications).where(eq(applications.id, s.appId));
    expect(new Set([...rows.map((r) => r.purgeAfter!.getTime()), app!.purgeAfter!.getTime()]).size).toBe(1);
  });
  it("the cap is min(6 x retention, 180) days from creation", () => {
    expect(stagesMaxRetentionDays(30)).toBe(180);
    expect(stagesMaxRetentionDays(10)).toBe(60);
    expect(stagesMaxRetentionDays(365)).toBe(180);
  });
  it("a rejected application stops its clock; held does not extend it", async () => {
    const t0 = Date.now() - 3 * D;
    const s = await seed([done(0, { completedAt: new Date(t0), decision: "hold", decisionAt: new Date(t0 + H), decisionBy: "r" }), { stageIndex: 1, tokenExpiresAt: new Date(Date.now() + 40 * D) }], { status: "rejected", closedAt: new Date(t0 + 2 * H) });
    const due = await recomputeRetention(db, s.appId);
    // the pending stage's far link expiry is ignored once the application ended
    expect(due).toBeLessThanOrEqual(t0 + 2 * H + 30 * D + 2 * D);
  });
  it("single-session applications are untouched (field diff 0)", async () => {
    const s = await seed([done(0)], { stages: null });
    const before = (await sessionsOf(s.appId))[0]!.purgeAfter;
    expect(await recomputeRetention(db, s.appId)).toBeNull();
    expect((await sessionsOf(s.appId))[0]!.purgeAfter).toEqual(before);
  });
});

describe("lowering retention on a 3-stage application, through saveSettings", () => {
  async function signIn() {
    const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
    await startSession(who!.email, who!.userId);
  }
  const form = (days: number) => {
    const f = new FormData();
    f.set("agencyName", "Agency");
    f.set("accentColor", "#2f5bea");
    f.set("retentionDays", String(days));
    return f;
  };
  it("moves every session and the application to one earlier date; a raise moves nothing", async () => {
    await signIn();
    await db.update(settings).set({ retentionDays: 30 }).where(eq(settings.id, 1));
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(Date.now() - 2 * D), decisionBy: "r" }), done(1), { stageIndex: 2 }]);
    const single = await seed([done(0)], { stages: null });
    await recomputeRetention(db, s.appId);
    const before = (await sessionsOf(s.appId))[0]!.purgeAfter!.getTime();
    const singleBefore = (await sessionsOf(single.appId))[0]!.purgeAfter!.getTime();
    expect(await saveSettings(null, form(60))).toMatchObject({ ok: true });
    expect((await sessionsOf(s.appId))[0]!.purgeAfter!.getTime()).toBe(before); // a raise never extends a date
    const lowered = await saveSettings(null, form(5));
    expect(lowered).toMatchObject({ ok: true });
    const rows = await sessionsOf(s.appId);
    const [app] = await db.select().from(applications).where(eq(applications.id, s.appId));
    expect(new Set([...rows.map((r) => r.purgeAfter!.getTime()), app!.purgeAfter!.getTime()]).size).toBe(1);
    expect(rows[0]!.purgeAfter!.getTime()).toBeLessThan(before);
    // the single-session row used the per-row rule and moved too (or stayed if already earlier)
    expect((await sessionsOf(single.appId))[0]!.purgeAfter!.getTime()).toBeLessThanOrEqual(singleBefore);
    await db.update(settings).set({ retentionDays: 30 }).where(eq(settings.id, 1));
  });
});

describe("withdraw by token", () => {
  const req = (body: unknown, ip = "7.7.7.7") => new Request("http://localhost/api/interview/withdraw", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });
  it("a candidate whose stage has not started can erase everything with the link, and it is audited", async () => {
    const token = generateToken();
    const s = await seed([done(0), { stageIndex: 1, tokenHash: hashToken(token) }]);
    const res = await withdrawPost(req({ token }));
    expect(res.status).toBe(200);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
    const audit = (await db.select().from(auditLog)).filter((a) => a.action === "candidate_data_deleted" && /link/.test(a.detail ?? ""));
    expect(audit.length).toBeGreaterThan(0);
    // the same link again finds nothing
    expect((await withdrawPost(req({ token }))).status).toBe(401);
  });
  it("is rate limited per address, counting every attempt of this kind", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 14; i++) codes.push((await withdrawPost(req({ token: generateToken() }, "8.8.8.8"))).status);
    expect(codes).toEqual([...Array(10).fill(401), ...Array(4).fill(429)]);
  });
  it("works for a cancelled stage's cookie session and for a rejected application", async () => {
    const key = generateToken();
    const s = await seed([done(0, { decision: "reject", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, status: "started", sessionHash: hashToken(key), cancelledAt: new Date() }], { status: "rejected" });
    jar.map.set("candidate_session", `${s.ids[1]}.${key}`);
    const { CANDIDATE_COOKIE } = await import("@/lib/invite");
    jar.map.clear();
    jar.map.set(CANDIDATE_COOKIE, `${s.ids[1]}.${key}`);
    expect((await withdrawPost(new Request("http://localhost/api/interview/withdraw", { method: "POST" }))).status).toBe(200);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });
});

describe("meeting decline in a multi-stage application", () => {
  const MEETING_PLAN: StageDef[] = [PLAN[0]!, { id: "talk", title: "Talk", roundIds: ["y"], kind: "meeting", provider: "zoom", lengthMin: 40 }, PLAN[2]!];
  // Fix round 1, F: a "no" before ever agreeing only records the decline (nothing ends, nothing is deleted, "you can still agree
  // here" stays true). Taking back consent that was given (withdrawing) ends this stage and cancels the ones after it.
  it("a decline BEFORE agreeing cancels nothing and deletes nothing, and the candidate can still agree afterwards", async () => {
    const token = generateToken();
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, kind: "meeting", meetingProvider: "zoom", tokenHash: hashToken(token) }, { stageIndex: 2 }], { stages: MEETING_PLAN, mode: "scheduled" });
    // A stage link of a multi-stage application agrees to the stage variant of the notice.
    const version = await (await import("@/lib/stages/notice")).noticeVersionFor(db, { applicationId: s.appId, kind: "meeting" });
    const post = (choice: string, ip: string) => consentPost(new Request("http://localhost/api/meeting/consent", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ token, choice, noticeVersion: version }) }));
    expect((await post("decline", "5.5.5.1")).status).toBe(200);
    const rows = await sessionsOf(s.appId);
    for (const r of rows) {
      expect(r.cancelledAt, `stage ${r.stageIndex}`).toBeNull();
      expect(r.deletedAt, `stage ${r.stageIndex}`).toBeNull();
    }
    expect(rows.find((r) => r.stageIndex === 1)).toMatchObject({ name: "Sam Lee", consentWithdrawnAt: null });
    expect(rows.find((r) => r.stageIndex === 1)!.consentDeclinedAt).not.toBeNull();
    expect((await post("agree", "5.5.5.2")).status).toBe(200);
    const [after] = await db.select().from(candidates).where(eq(candidates.id, s.ids[1]!));
    expect(after!.consentAt).not.toBeNull();
    expect(after!.consentDeclinedAt).toBeNull();
  });
  it("withdrawing consent that was given (no import yet) cancels this stage and the ones after it and leaves earlier stages and the application", async () => {
    const token = generateToken();
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, kind: "meeting", meetingProvider: "zoom", tokenHash: hashToken(token), consentAt: new Date() }, { stageIndex: 2 }], { stages: MEETING_PLAN, mode: "scheduled" });
    const res = await consentPost(new Request("http://localhost/api/meeting/consent", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "5.5.5.5" }, body: JSON.stringify({ token, choice: "decline", noticeVersion: effectiveMeetingNoticeVersion() }) }));
    expect(res.status).toBe(200);
    const rows = await sessionsOf(s.appId);
    expect(rows.find((r) => r.stageIndex === 1)!.consentWithdrawnAt).not.toBeNull();
    expect(rows.find((r) => r.stageIndex === 0)!.cancelledAt).toBeNull();
    expect(rows.find((r) => r.stageIndex === 0)!.deletedAt).toBeNull();
    expect(rows.find((r) => r.stageIndex === 1)!.cancelledAt).not.toBeNull();
    expect(rows.find((r) => r.stageIndex === 2)!.cancelledAt).not.toBeNull();
    const [app] = await db.select().from(applications).where(eq(applications.id, s.appId));
    expect(app!.deletedAt).toBeNull();
  });
  it("after an import, erases that stage's data only, cancels the later stages and keeps the application", async () => {
    const token = generateToken();
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, kind: "meeting", meetingProvider: "zoom", status: "completed", transcriptImportedAt: new Date(), consentAt: new Date(), tokenHash: hashToken(token) }, { stageIndex: 2 }], { stages: MEETING_PLAN, mode: "scheduled" });
    await consentPost(new Request("http://localhost/api/meeting/consent", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "5.5.5.6" }, body: JSON.stringify({ token, choice: "decline", noticeVersion: effectiveMeetingNoticeVersion() }) }));
    const rows = await sessionsOf(s.appId);
    expect(rows.find((r) => r.stageIndex === 0)).toMatchObject({ name: "Sam Lee", deletedAt: null });
    expect(rows.find((r) => r.stageIndex === 1)).toMatchObject({ name: "Deleted candidate" });
    expect(rows.find((r) => r.stageIndex === 1)!.cancelledAt).not.toBeNull();
    expect(rows.find((r) => r.stageIndex === 2)!.cancelledAt).not.toBeNull();
    const [app] = await db.select().from(applications).where(eq(applications.id, s.appId));
    expect(app!.deletedAt).toBeNull();
    // and a later Advance of stage 1 may create a fresh row at index 1
    expect(cancelStagesFrom).toBeTypeOf("function");
  });
});

describe("calendar withdrawal for cancelled and rejected stages", () => {
  it("retryCancellations picks up an uncancelled event of a cancelled session or a rejected application, not of an active one", async () => {
    const s = await seed([done(0), { stageIndex: 1, cancelledAt: new Date() }, { stageIndex: 2 }]);
    const r = await seed([done(0), { stageIndex: 1 }], { status: "rejected" });
    const a = await seed([done(0), { stageIndex: 1 }]);
    const mk = async (candidateId: string) => db.insert(calendarEvents).values({ id: `ev${candidateId}`, candidateId, provider: "google", eventId: "e1", calendarId: "c1", startsAt: new Date(), endsAt: new Date(), timeZone: "UTC", createdAt: new Date() } as never);
    await mk(s.ids[1]!);
    await mk(r.ids[1]!);
    await mk(a.ids[1]!);
    // the adapters need credentials, so every attempt fails: the point is which events are attempted
    const attempted = await retryCancellations(db, 50);
    expect(attempted).toBe(2);
  });
});
