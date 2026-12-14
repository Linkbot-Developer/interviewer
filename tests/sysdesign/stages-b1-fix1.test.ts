import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { eq } from "drizzle-orm";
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

import { regenerateInviteAction, reopenInterviewAction, setDecision } from "@/app/dashboard/actions";
import { POST as withdrawPost } from "@/app/api/interview/withdraw/route";
import { cancelStage, rescheduleStage, sendNextLink } from "@/app/dashboard/stages/actions";
import { authenticate, startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, ratings, rateLimits, settings } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { finalize, type EndReason } from "@/lib/interview/session";
import { candidateFromSession, generateToken, hashToken, sessionCookieValue } from "@/lib/invite";
import { purgeExpired, recomputeRetention, stagesMaxRetentionDays } from "@/lib/retention";
import { getApplicationView } from "@/lib/stages/api";
import { decide } from "@/lib/stages/decide";
import { transition } from "@/lib/stages/machine";
import { inviteApplicantCore } from "@/lib/stages/invite-applicant";
import { cancelSession, importStageBlock, issueStageLink } from "@/lib/stages/links";
import { stagePresets } from "@/lib/stages/presets";
import type { StageDef } from "@/lib/stages/types";

// b1 fix round 1: one regression test per finding of the panel reviews (A..J, minors, the retention cap that wins).

const ENV_EMAIL = "boss@example.com";
const ENV_PASSWORD = "bootstrap-password-1";
const H = 3_600_000;
const D = 24 * H;
const PLAN: StageDef[] = [
  { id: "a", title: "Screen", roundIds: ["x"], kind: "ai", lengthMin: 20 },
  { id: "b", title: "Deep dive", roundIds: ["y"], kind: "ai", lengthMin: 30 },
];
const SINGLE: StageDef[] = [PLAN[0]!];
const GENERIC = "You can't do that on this stage.";
let db: Db;
let seq = 0;

const saltHash = (pw: string) => {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(pw, salt, 64).toString("hex")}`;
};

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-stages-b1fix1-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
  process.env.SESSION_SECRET = "x".repeat(40);
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.APP_URL = "http://localhost:3000";
  process.env.TRUSTED_PROXY_HOPS = "1";
  delete process.env.ANTHROPIC_API_KEY;
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
  const input = { title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: new Date(), updatedAt: new Date() });
  await db.insert(settings).values({ id: 1, retentionDays: 30, transcriptProviders: [], updatedAt: new Date() } as never).onConflictDoNothing();
});
beforeEach(async () => {
  jar.map.clear();
  await db.delete(rateLimits);
});
afterEach(() => vi.restoreAllMocks());

async function signIn() {
  const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
  await startSession(who!.email, who!.userId);
}

type Row = Partial<typeof candidates.$inferInsert> & { stageIndex: number };
async function seed(rows: Row[], opts: { plan?: StageDef[]; mode?: "combined" | "scheduled" | "gated"; app?: Partial<typeof applications.$inferInsert>; legacy?: boolean } = {}) {
  const n = ++seq;
  const now = Date.now();
  const plan = opts.plan ?? PLAN;
  const appId = `f1a${n}`;
  if (!opts.legacy) {
    await db.insert(applications).values({ id: appId, jobId: "job1", mode: opts.mode ?? "gated", stages: plan, status: "active", createdAt: new Date(now - 5 * D), idempotencyKey: `f1key${n}`, purgeAfter: new Date(now + 20 * D), ...opts.app });
  }
  const ids: string[] = [];
  for (const r of rows) {
    const id = `f1c${n}_${r.stageIndex}`;
    ids.push(id);
    await db.insert(candidates).values({
      id, jobId: "job1", name: "Sam Lee", email: "sam.lee@example.com", applicationId: opts.legacy ? null : appId, stageId: plan[r.stageIndex]?.id, tokenHash: hashToken(generateToken()),
      tokenExpiresAt: new Date(now + 5 * D), createdAt: new Date(now - 5 * D), purgeAfter: new Date(now + 20 * D), ...r,
    });
  }
  return { appId, ids };
}
const done = (stageIndex: number, extra: Partial<Row> = {}): Row => ({ stageIndex, status: "completed", completedAt: new Date(Date.now() - H), tokenConsumedAt: new Date(Date.now() - 2 * H), ...extra });
const rowOf = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;
const appOf = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;
const sessionsOf = (appId: string) => db.select().from(candidates).where(eq(candidates.applicationId, appId));
const rate = (candidateId: string, role: "first" | "second", email: string, userId: string | null = null) =>
  db.insert(ratings).values({ id: `rt${++seq}`, candidateId, jobId: "job1", competencyId: "c1", score: 3, raterEmail: email, raterUserId: userId, role, createdAt: new Date() });

const REASONS: EndReason[] = ["completed", "candidate_ended", "connection_lost", "time_limit"];

describe("A. single-stage and legacy sessions can be decided whatever ended them", () => {
  for (const legacy of [false, true]) {
    for (const reason of REASONS) {
      for (const decision of ["shortlist", "reject", "hold"] as const) {
        it(`${legacy ? "legacy row" : "single-stage application"} ended by ${reason}: ${decision}`, async () => {
          await signIn();
          const s = await seed([done(0, { endedReason: reason })], { plan: SINGLE, legacy });
          const r = await setDecision(s.ids[0]!, decision);
          expect(r, "returns an outcome").toMatchObject({ ok: true });
          expect((await rowOf(s.ids[0]!)).decision).toBe(decision);
          if (!legacy) expect((await appOf(s.appId)).status).toBe({ shortlist: "shortlisted", reject: "rejected", hold: "active" }[decision]);
        });
      }
    }
  }

  it("a change of decision is ONE atomic write: shortlist -> reject -> hold -> shortlist, the application status follows", async () => {
    await signIn();
    const s = await seed([done(0, { endedReason: "time_limit" })], { plan: SINGLE });
    for (const [to, decision, status] of [["shortlist", "shortlist", "shortlisted"], ["reject", "reject", "rejected"], ["hold", "hold", "active"], ["shortlist", "shortlist", "shortlisted"]] as const) {
      expect(await setDecision(s.ids[0]!, to), to).toMatchObject({ ok: true });
      expect((await rowOf(s.ids[0]!)).decision, to).toBe(decision);
      expect((await appOf(s.appId)).status, to).toBe(status);
    }
    expect(await setDecision(s.ids[0]!, null)).toMatchObject({ ok: true });
    expect((await rowOf(s.ids[0]!)).decision).toBeNull();
    expect((await appOf(s.appId)).status).toBe("active");
  });

  it("a refused change keeps the old decision and returns the reason", async () => {
    await signIn();
    const s = await seed([done(0, { decision: "hold", decisionAt: new Date(), decisionBy: "other@example.com" })], { plan: SINGLE });
    // the session is no longer a finished interview (reopened): the change is refused by the machine BEFORE anything is cleared
    await db.update(candidates).set({ status: "started", completedAt: null }).where(eq(candidates.id, s.ids[0]!));
    const r = await decide(db, s.ids[0]!, "recruiter_reject", "boss@example.com", { userId: null, replace: true });
    expect(r).toMatchObject({ ok: false, reason: "wrong_state" });
    expect((await rowOf(s.ids[0]!)).decision).toBe("hold");
    expect((await appOf(s.appId)).status).toBe("active");
  });

  it("shortlisted cannot be rejected through the machine: an explicit wrong_state refusal", () => {
    expect(transition("shortlisted", "recruiter_reject", { confirmed: true, singleStage: false } as never)).toEqual({ refused: true, reason: "wrong_state" });
  });
});

describe("B. a finished session stays readable by the candidate whatever the recruiter decided", () => {
  it("single-stage: after reject (and shortlist) the cookie still resolves for the page; strict (live-interview writes) refuses", async () => {
    await signIn();
    for (const decision of ["hold", "reject", "shortlist"] as const) {
      const key = generateToken();
      const s = await seed([done(0, { sessionHash: hashToken(key) })], { plan: SINGLE });
      await setDecision(s.ids[0]!, decision);
      const cookie = sessionCookieValue(s.ids[0]!, key);
      expect((await candidateFromSession(db, cookie))?.id, `${decision}: page lookup`).toBe(s.ids[0]);
      if (decision === "reject") expect(await candidateFromSession(db, cookie, { strict: true }), "reject: strict").toBeUndefined();
    }
  });
  it("an unfinished session of a rejected application is still refused", async () => {
    const key = generateToken();
    const s = await seed([{ stageIndex: 0, status: "started", sessionHash: hashToken(key) }], { plan: SINGLE, app: { status: "rejected" } });
    expect(await candidateFromSession(db, sessionCookieValue(s.ids[0]!, key))).toBeUndefined();
  });
});

describe("C. importing into a stage that cannot take it", () => {
  it("is refused for a cancelled stage, an ended application, and a stage whose predecessor was not advanced", async () => {
    const cancelled = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, cancelledAt: new Date() }]);
    expect(await importStageBlock(db, { id: cancelled.ids[1]!, applicationId: cancelled.appId })).toMatch(/cancelled/);
    const ended = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1 }], { app: { status: "rejected" } });
    expect(await importStageBlock(db, { id: ended.ids[1]!, applicationId: ended.appId })).toMatch(/ended/);
    const early = await seed([done(0), { stageIndex: 1 }]);
    expect(await importStageBlock(db, { id: early.ids[1]!, applicationId: early.appId })).toMatch(/previous stage/);
    const fine = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1 }]);
    expect(await importStageBlock(db, { id: fine.ids[1]!, applicationId: fine.appId })).toBeNull();
    expect(await importStageBlock(db, { id: "x", applicationId: null })).toBeNull();
  });
});

describe("D. one retention date per multi-stage application, capped at created + the cap", () => {
  const capOf = (a: { createdAt: Date }) => a.createdAt.getTime() + stagesMaxRetentionDays(30) * D;
  it("finalize of a stage in an old application does not write a per-row date and stays within the cap", async () => {
    const s = await seed([{ stageIndex: 0, status: "started", startedAt: new Date(Date.now() - H) }, { stageIndex: 1 }], { app: { createdAt: new Date(Date.now() - 175 * D) } });
    const [row] = await db.select().from(candidates).where(eq(candidates.id, s.ids[0]!));
    await finalize(db, row!, "completed");
    const app = await appOf(s.appId);
    expect(app.purgeAfter!.getTime()).toBeLessThanOrEqual(capOf(app));
    for (const r of await sessionsOf(s.appId)) expect(r.purgeAfter!.getTime(), `stage ${r.stageIndex}`).toBe(app.purgeAfter!.getTime());
  });
  it("a single session keeps today's rule: completion + retention days", async () => {
    const s = await seed([{ stageIndex: 0, status: "started", startedAt: new Date(Date.now() - H) }], { legacy: true });
    const [row] = await db.select().from(candidates).where(eq(candidates.id, s.ids[0]!));
    const before = Date.now();
    const out = await finalize(db, row!, "completed");
    expect(out.purgeAfter!.getTime()).toBeGreaterThanOrEqual(before + 30 * D);
    expect(out.purgeAfter!.getTime()).toBeLessThanOrEqual(Date.now() + 30 * D);
  });
  it("regenerating a link on an old application stays within created + cap", async () => {
    await signIn();
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1 }], { app: { createdAt: new Date(Date.now() - 175 * D) } });
    const r = await regenerateInviteAction(s.ids[1]!);
    expect(r.ok).toBe(true);
    const app = await appOf(s.appId);
    expect(app.purgeAfter!.getTime()).toBeLessThanOrEqual(capOf(app));
    expect((await rowOf(s.ids[1]!)).purgeAfter!.getTime()).toBe(app.purgeAfter!.getTime());
  });
  it("recomputeRetention itself never goes past the cap", async () => {
    const s = await seed([done(0), { stageIndex: 1, tokenExpiresAt: new Date(Date.now() + 90 * D) }], { app: { createdAt: new Date(Date.now() - 170 * D) } });
    await recomputeRetention(db, s.appId);
    const app = await appOf(s.appId);
    expect(app.purgeAfter!.getTime()).toBeLessThanOrEqual(capOf(app));
  });
  it("purgeExpired follows the application's date, not a later date on one session", async () => {
    const s = await seed([done(0, { decision: "hold", decisionAt: new Date(), decisionBy: "r", purgeAfter: new Date(Date.now() + 30 * D) })], { app: { purgeAfter: new Date(Date.now() - D), status: "active" } });
    await purgeExpired(db);
    expect((await rowOf(s.ids[0]!)).deletedAt).not.toBeNull();
  });
});

describe("E. a gated stage that is unlocked but not sent yet is kept until the cap, not longer", () => {
  const make = async () => {
    const createdAt = new Date(Date.now() - 38 * D);
    return seed([done(0, { decision: "proceed", decisionAt: new Date(Date.now() - 37 * D), decisionBy: "r", purgeAfter: new Date(Date.now() - D) }), { stageIndex: 1, tokenExpiresAt: new Date(Date.now() - 8 * D), purgeAfter: new Date(Date.now() - D), unlockedAt: new Date(Date.now() - 37 * D) }], { app: { createdAt, purgeAfter: new Date(Date.now() - D) } });
  };
  it("Advance + 38 days: not purged", async () => {
    const s = await make();
    await purgeExpired(db);
    expect((await sessionsOf(s.appId)).some((r) => r.deletedAt)).toBe(false);
  });
  it("purged exactly at the cap: not before, not after", async () => {
    const s = await make();
    const app = await appOf(s.appId);
    const cap = app.createdAt.getTime() + stagesMaxRetentionDays(30) * D;
    await purgeExpired(db, "system", new Date(cap - H));
    expect((await sessionsOf(s.appId)).some((r) => r.deletedAt), "an hour before the cap").toBe(false);
    await purgeExpired(db, "system", new Date(cap + H));
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt), "an hour after the cap").toBe(true);
  });
});

describe("G. Advance, Hold, Advance on a scheduled job", () => {
  it("the new stage row's token outlives its window by the grace, and a new link can replace an expired one", async () => {
    await signIn();
    const closeAt = Date.now() + 50 * D;
    const s = await seed([done(0), { stageIndex: 1, openAt: new Date(Date.now() + 10 * D), closeAt: new Date(closeAt) }], { mode: "scheduled" });
    const opts = { userId: null, confirmed: true, acknowledged: true };
    expect((await decide(db, s.ids[0]!, "recruiter_advance", "r@example.com", opts)).ok).toBe(true);
    expect((await decide(db, s.ids[0]!, "recruiter_hold", "r@example.com", opts)).ok).toBe(true);
    expect((await sessionsOf(s.appId)).find((r) => r.stageIndex === 1)!.cancelledAt).not.toBeNull();
    const adv = await decide(db, s.ids[0]!, "recruiter_advance", "r@example.com", opts);
    expect(adv.ok).toBe(true);
    const live = (await sessionsOf(s.appId)).find((r) => r.stageIndex === 1 && !r.cancelledAt)!;
    expect(live.closeAt!.getTime()).toBe(closeAt);
    expect(live.tokenExpiresAt.getTime()).toBeGreaterThanOrEqual(closeAt + D);
    // the old token ran out: regenerate must still work
    await db.update(candidates).set({ tokenExpiresAt: new Date(Date.now() - H), linkIssuedAt: new Date(Date.now() - 2 * D) }).where(eq(candidates.id, live.id));
    expect((await issueStageLink(db, live.id, { ttlDays: 7, regenerate: true })).ok).toBe(true);
    expect((await issueStageLink(db, live.id, { ttlDays: 7 })).ok, "sendNextLink never replaces an issued link").toBe(false);
  });
});

describe("H. later stages get no link or invitation at invite time", () => {
  it("scheduled mode: only stage 1 has a link; later rows have none issued", async () => {
    const guide = templateGuide({ title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 45 });
    const stages = stagePresets(guide).find((p) => p.id === "three")!.stages;
    await db.insert(jobs).values({ id: "jobH", title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 45, language: "en-US", status: "published", guide, stageMode: "scheduled", stages, createdAt: new Date(), updatedAt: new Date() });
    const start = Date.now() + D;
    const windows = stages.map((s, i) => ({ stageId: s.id, openAt: start + i * 3 * D, closeAt: start + i * 3 * D + 2 * D }));
    const r = await inviteApplicantCore(db, "jobH", { name: "Sam Lee", email: "h@example.com", windows }, { actor: "r@example.com", base: "https://example.test" });
    expect(r.ok).toBe(true);
    const rows = (await sessionsOf(r.applicationId!)).sort((a, b) => a.stageIndex - b.stageIndex);
    expect(rows[0]!.linkIssuedAt).not.toBeNull();
    for (const later of rows.slice(1)) expect(later.linkIssuedAt, `stage ${later.stageIndex}`).toBeNull();
  });
});

describe("I. the blind rater is refused by every stage action with one generic text", () => {
  it("sendNextLink, rescheduleStage and cancelStage", async () => {
    await signIn();
    const s = await seed([done(0, { secondRating: "requested" })]);
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    const results = [await sendNextLink(s.ids[0]!), await rescheduleStage(s.ids[0]!, Date.now() + D, Date.now() + 2 * D), await cancelStage(s.ids[0]!)];
    for (const r of results) expect(r).toEqual({ ok: false, error: GENERIC });
    expect((await rowOf(s.ids[0]!)).cancelledAt).toBeNull();
  });
});

describe("J. decide and notes", () => {
  it("the first compare-and-set also needs the status the decision was based on (a reopened session cannot be decided from a stale read)", async () => {
    const s = await seed([done(0)], { plan: SINGLE });
    await db.update(candidates).set({ status: "started", completedAt: null }).where(eq(candidates.id, s.ids[0]!));
    const r = await decide(db, s.ids[0]!, "recruiter_reject", "r@example.com", { userId: null, confirmed: true });
    expect(r.ok).toBe(false);
    expect((await rowOf(s.ids[0]!)).decision).toBeNull();
  });
});

describe("cap at invite, plan validation, the application view", () => {
  const guide = templateGuide({ title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 45 });
  const stages = stagePresets(guide).find((p) => p.id === "two")!.stages;
  const job = async (id: string, withPlan: boolean) => {
    await db.insert(jobs).values({ id, title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 45, language: "en-US", status: "published", guide, stageMode: withPlan ? "scheduled" : "combined", stages: withPlan ? stages : null, createdAt: new Date(), updatedAt: new Date() });
    return id;
  };
  const ctx = { actor: "r@example.com", base: "https://example.test" };
  const winFor = (lastClose: number) => stages.map((s, i) => ({ stageId: s.id, openAt: i === stages.length - 1 ? lastClose - 2 * D : Date.now() + D, closeAt: i === stages.length - 1 ? lastClose : Date.now() + 3 * D }));
  it("a window ending after created + the cap is refused, naming the cap in days", async () => {
    const j = await job("jobCap", true);
    const r = await inviteApplicantCore(db, j, { name: "Sam Lee", email: "cap1@example.com", windows: winFor(Date.now() + 181 * D) }, ctx);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toMatch(/180 days/);
    expect((await inviteApplicantCore(db, j, { name: "Sam Lee", email: "cap2@example.com", windows: winFor(Date.now() + 170 * D) }, ctx)).ok).toBe(true);
  });
  it("a malformed plan sent with the invite is refused; a plan sent for a published plan is ignored", async () => {
    const bare = await job("jobBare", false);
    const bad = [{ id: "a", title: "x".repeat(81), roundIds: ["r1"], kind: "ai", lengthMin: 20 }] as unknown as StageDef[];
    expect((await inviteApplicantCore(db, bare, { name: "Sam Lee", email: "p1@example.com", mode: "gated", stages: bad }, ctx)).ok).toBe(false);
    const huge = Array.from({ length: 11 }, (_, i) => ({ id: `s${i}`, title: "t", roundIds: ["r1"], kind: "ai" as const, lengthMin: 20 }));
    expect((await inviteApplicantCore(db, bare, { name: "Sam Lee", email: "p2@example.com", mode: "gated", stages: huge }, ctx)).ok).toBe(false);
    const planned = await job("jobPlanned", true);
    const forged = [{ id: "z", title: "Forged", roundIds: ["r1"], kind: "ai" as const, lengthMin: 5 }];
    const r = await inviteApplicantCore(db, planned, { name: "Sam Lee", email: "p3@example.com", stages: forged, windows: winFor(Date.now() + 20 * D) }, ctx);
    expect(r.ok).toBe(true);
    const [app] = await db.select().from(applications).where(eq(applications.id, r.applicationId!));
    expect(app!.stages).toEqual(stages);
  });
  it("ApplicationView carries meetingPlatformCount (same definition as StageContext), absent for a blind viewer", async () => {
    const meeting: StageDef[] = [PLAN[0]!, { id: "m1", title: "Talk", roundIds: ["y"], kind: "meeting", provider: "zoom", lengthMin: 40 }, { id: "m2", title: "Talk 2", roundIds: ["z"], kind: "meeting", provider: "google", lengthMin: 40 }];
    const s = await seed([done(0), { stageIndex: 1, kind: "meeting", meetingProvider: "zoom" }, { stageIndex: 2, kind: "meeting", meetingProvider: "google" }], { plan: meeting, mode: "scheduled" });
    const view = await getApplicationView(db, s.appId, { email: ENV_EMAIL, userId: null, isAdmin: true } as never);
    expect(view?.meetingPlatformCount).toBe(2);
    const none = await seed([done(0), { stageIndex: 1 }]);
    expect((await getApplicationView(db, none.appId, { email: ENV_EMAIL, userId: null, isAdmin: true } as never))?.meetingPlatformCount).toBe(0);
  });
});

// ---------- fix round 2 ----------

describe("R2-1. a single-session application purges on the SESSION's own date, never on the application's", () => {
  const single = (row: Partial<Row>, appPurge: Date | null = new Date(Date.now() - D)) =>
    seed([{ stageIndex: 0, ...row }], { plan: SINGLE, mode: "combined", app: { purgeAfter: appPurge, stages: null } });
  const leftAlone = async (s: { ids: string[] }) => expect((await rowOf(s.ids[0]!)).deletedAt).toBeNull();

  it("a session completed late: application date older than the row date is ignored until the row date", async () => {
    const s = await single(done(0, { purgeAfter: new Date(Date.now() + 10 * D) }));
    await purgeExpired(db);
    await leftAlone(s);
    await purgeExpired(db, "system", new Date(Date.now() + 11 * D));
    expect((await rowOf(s.ids[0]!)).deletedAt).not.toBeNull();
  });
  it("a late finish (finalize) of a session whose application date was set at invite", async () => {
    const s = await single({ status: "started", startedAt: new Date(Date.now() - H), purgeAfter: new Date(Date.now() - D) });
    const [row] = await db.select().from(candidates).where(eq(candidates.id, s.ids[0]!));
    await finalize(db, row!, "completed");
    await purgeExpired(db);
    await leftAlone(s);
  });
  it("a row copied by the 0011 backfill (same date on both, no stage plan) then finalized later", async () => {
    const past = new Date(Date.now() - 2 * D);
    const s = await seed([{ stageIndex: 0, status: "started", startedAt: new Date(Date.now() - H), purgeAfter: past }], { legacy: false, plan: SINGLE, mode: "combined", app: { purgeAfter: past, stages: null } });
    const [row] = await db.select().from(candidates).where(eq(candidates.id, s.ids[0]!));
    await finalize(db, row!, "candidate_ended");
    await purgeExpired(db);
    await leftAlone(s);
  });
  it("regenerate moves the row date later and the old application date does not erase it", async () => {
    await signIn();
    const s = await single({ purgeAfter: new Date(Date.now() - D), tokenExpiresAt: new Date(Date.now() - H) });
    expect((await regenerateInviteAction(s.ids[0]!)).ok).toBe(true);
    expect((await rowOf(s.ids[0]!)).purgeAfter!.getTime()).toBeGreaterThan(Date.now());
    await purgeExpired(db);
    await leftAlone(s);
  });
  it("reopen moves the row date later and the old application date does not erase it", async () => {
    await signIn();
    const s = await single({ status: "completed", completedAt: new Date(Date.now() - H), endedReason: "time_limit", purgeAfter: new Date(Date.now() - D) });
    expect((await reopenInterviewAction(s.ids[0]!)).ok).toBe(true);
    await purgeExpired(db);
    await leftAlone(s);
  });
  it("a late meeting import (row date later than the application's) is left alone, and a loose legacy row purges on its own date", async () => {
    const s = await single({ kind: "meeting", meetingProvider: "zoom", status: "completed", completedAt: new Date(Date.now() - H), transcriptImportedAt: new Date(), purgeAfter: new Date(Date.now() + 25 * D) });
    await purgeExpired(db);
    await leftAlone(s);
    const legacy = await seed([done(0, { purgeAfter: new Date(Date.now() - H) })], { legacy: true });
    await purgeExpired(db);
    expect((await rowOf(legacy.ids[0]!)).deletedAt).not.toBeNull();
  });
  it("the row date being due still purges a single-session application", async () => {
    const s = await single(done(0, { purgeAfter: new Date(Date.now() - H) }), new Date(Date.now() + 40 * D));
    await purgeExpired(db);
    expect((await rowOf(s.ids[0]!)).deletedAt).not.toBeNull();
  });
});

describe("R2-2. a closed single-stage application cannot be changed", () => {
  it("replace is refused on a closed application and nothing moves; active, rejected, shortlisted still change", async () => {
    const s = await seed([done(0, { decision: "hold", decisionAt: new Date(), decisionBy: "r" })], { plan: SINGLE, app: { status: "closed", closedAt: new Date() } });
    const r = await decide(db, s.ids[0]!, "recruiter_reject", "boss@example.com", { userId: null, replace: true });
    expect(r).toMatchObject({ ok: false, reason: "application_closed" });
    expect((await rowOf(s.ids[0]!)).decision).toBe("hold");
    expect((await appOf(s.appId)).status).toBe("closed");
    for (const status of ["active", "rejected", "shortlisted"] as const) {
      const t = await seed([done(0, { decision: status === "rejected" ? "reject" : status === "shortlisted" ? "shortlist" : "hold", decisionAt: new Date(), decisionBy: "r" })], { plan: SINGLE, app: { status, closedAt: status === "active" ? null : new Date() } });
      expect((await decide(db, t.ids[0]!, "recruiter_hold", "boss@example.com", { userId: null, replace: true })).ok, status).toBe(true);
      expect((await appOf(t.appId)).status, status).toBe("active");
    }
  });
});

describe("R2-3. a cancelled stage keeps its token hash and its own link can still withdraw", () => {
  it("cancelSession leaves token_hash alone; withdraw-by-link then erases the application", async () => {
    const token = generateToken();
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, tokenHash: hashToken(token) }]);
    expect(await cancelSession(db, s.ids[1]!, new Date())).toBe(true);
    const after = await rowOf(s.ids[1]!);
    expect(after.cancelledAt).not.toBeNull();
    expect(after.tokenHash).toBe(hashToken(token));
    const res = await withdrawPost(new Request("http://localhost/api/interview/withdraw", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9" }, body: JSON.stringify({ token }) }));
    expect(res.status).toBe(200);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });
});
