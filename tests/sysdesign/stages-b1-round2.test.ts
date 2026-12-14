import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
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

import { setDecision } from "@/app/dashboard/actions";
import { advanceStage, holdStage, rejectStage, rescheduleStage, sendNextLink, shortlistStage } from "@/app/dashboard/stages/actions";
import { POST as consentPost } from "@/app/api/meeting/consent/route";
import { POST as withdrawPost } from "@/app/api/interview/withdraw/route";
import { authenticate, startSession } from "@/lib/auth";
import { applicationPseudonym } from "@/lib/audit";
import { getDb, type Db } from "@/lib/db";
import { applications, auditLog, calendarEvents, candidates, jobs, ratings, rateLimits, reports, settings, turns } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { initialState } from "@/lib/interview/state";
import { consumeInvite as consume, generateToken, hashToken } from "@/lib/invite";
import { CALENDARS } from "@/lib/meetings/calendar";
import { effectiveMeetingNoticeVersion } from "@/lib/processors";
import { CANNOT_DECIDE_STAGE } from "@/lib/review/ledger";
import { getApplicationView, loadStageContext } from "@/lib/stages/api";
import { closeApplication, decide } from "@/lib/stages/decide";
import { rescheduleStageRow } from "@/lib/stages/schedule";
import type { StageDef } from "@/lib/stages/types";

// b1 round 2. (1) A blind rater of a stage cannot decide it (ledger.canDecide, wired into decide.ts).
// (2) Reschedule voids the old link and sets the stage back to "unsent"; sendNextLink then creates the one new calendar event.
// (3) Owner decision D-S1: meeting consent withdrawal is stage-scoped; every other withdrawal erases the whole application,
//     an expired link included. consent_withdrawn_at and StageContext.meetingConsent / hasMeetingStage.

const ENV_EMAIL = "boss@example.com";
const ENV_PASSWORD = "bootstrap-password-1";
const H = 3_600_000;
const PLAN: StageDef[] = [
  { id: "a", title: "Screen", roundIds: ["x"], kind: "ai", lengthMin: 20 },
  { id: "b", title: "Deep dive", roundIds: ["y"], kind: "ai", lengthMin: 30 },
];
const MEETING_PLAN: StageDef[] = [PLAN[0]!, { id: "talk", title: "Talk", roundIds: ["y"], kind: "meeting", provider: "zoom", lengthMin: 40 }, { id: "c", title: "Final", roundIds: ["z"], kind: "ai", lengthMin: 20 }];
let db: Db;
let seq = 0;

const saltHash = (pw: string) => {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(pw, salt, 64).toString("hex")}`;
};

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-stages-b1r2-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
  process.env.SESSION_SECRET = "x".repeat(40);
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.APP_URL = "http://localhost:3000";
  process.env.CALENDAR_ORGANIZER_EMAIL = "calendar@example.com";
  process.env.TRUSTED_PROXY_HOPS = "1";
  delete process.env.ANTHROPIC_API_KEY;
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
  const input = { title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: new Date(), updatedAt: new Date() });
  await db.insert(settings).values({ id: 1, retentionDays: 30, updatedAt: new Date() } as never).onConflictDoNothing();
  await db.update(settings).set({ calendarProvider: "lark" }).where(eq(settings.id, 1));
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
async function seed(rows: Row[], appPatch: Partial<typeof applications.$inferInsert> = {}, plan: StageDef[] = PLAN) {
  const n = ++seq;
  const now = Date.now();
  const appId = `r2a${n}`;
  await db.insert(applications).values({ id: appId, jobId: "job1", mode: "gated", stages: plan, status: "active", createdAt: new Date(now - 5 * 24 * H), idempotencyKey: `r2key${n}`, purgeAfter: new Date(now + 20 * 24 * H), ...appPatch });
  const ids: string[] = [];
  for (const r of rows) {
    const id = `r2c${n}_${r.stageIndex}`;
    ids.push(id);
    await db.insert(candidates).values({
      id, jobId: "job1", name: "Sam Lee", email: "sam.lee@example.com", applicationId: appId, stageId: plan[r.stageIndex]?.id, tokenHash: hashToken(generateToken()),
      tokenExpiresAt: new Date(now + 5 * 24 * H), createdAt: new Date(now - 5 * 24 * H), purgeAfter: new Date(now + 20 * 24 * H), note: "private note", ...r,
    });
  }
  return { appId, ids, n };
}
const completed = (stageIndex: number, extra: Partial<Row> = {}): Row => ({ stageIndex, status: "completed", completedAt: new Date(Date.now() - H), tokenConsumedAt: new Date(Date.now() - 2 * H), ...extra });
const rate = (candidateId: string, role: "first" | "second", email: string, userId: string | null = null) =>
  db.insert(ratings).values({ id: `rt${++seq}`, candidateId, jobId: "job1", competencyId: "c1", score: 3, raterEmail: email, raterUserId: userId, role, createdAt: new Date() });
const decisionOf = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!.decision;
const sessionsOf = (appId: string) => db.select().from(candidates).where(eq(candidates.applicationId, appId));

const consumeInvite = (d: Db, token: string) => consume(d, token, { mode: "voice", state: initialState() });

const EVENTS = ["recruiter_advance", "recruiter_hold", "recruiter_reject", "recruiter_shortlist"] as const;

describe("a blind rater cannot decide the stage", () => {
  it("viewer matrix, all four decisions: the first rater and unrestricted viewers decide; the blind second rater, the admin who did not rate and the second rater are refused, nothing is written", async () => {
    for (const event of EVENTS) {
      // Shortlist exists on the final stage only: for it the drawn interview is stage 2 of 2.
      const at = event === "recruiter_shortlist" ? 1 : 0;
      const make = async (second: boolean) => {
        const rows: Row[] = at === 1 ? [completed(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), completed(1, second ? { secondRating: "requested" } : {})] : [completed(0, second ? { secondRating: "requested" } : {})];
        return seed(rows);
      };
      const drawn = await make(true);
      const target = drawn.ids[at]!;
      await rate(target, "first", "first@example.com", "u-first");
      const plain = await make(false);

      const blind = await decide(db, target, event, "blind@example.com", { userId: "u-blind", confirmed: true });
      expect(blind, event).toEqual({ ok: false, reason: "not_allowed", error: CANNOT_DECIDE_STAGE });
      expect(await decisionOf(target), event).toBeNull();
      expect((await sessionsOf(drawn.appId)).length, event).toBe(at + 1);
      expect((await db.select().from(applications).where(eq(applications.id, drawn.appId)))[0]!.status).toBe("active");
      expect((await decide(db, target, event, ENV_EMAIL, { userId: null, confirmed: true })).ok, event).toBe(false);

      await rate(target, "second", "second@example.com", "u-second");
      expect((await decide(db, target, event, "second@example.com", { userId: "u-second", confirmed: true })).ok, event).toBe(false);

      expect((await decide(db, target, event, "first@example.com", { userId: "u-first", confirmed: true })).ok, event).toBe(true);
      expect((await decide(db, plain.ids[at]!, event, "other@example.com", { userId: "u-other", confirmed: true })).ok, event).toBe(true);
    }
  });

  it("the refusal is the same generic message and never says why", async () => {
    const drawn = await seed([completed(0, { secondRating: "requested" })]);
    await rate(drawn.ids[0]!, "first", "first@example.com", "u-first");
    const r = await decide(db, drawn.ids[0]!, "recruiter_advance", "blind@example.com", { userId: "u-blind" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).not.toMatch(/blind|rating|rater|second|drawn/i);
  });

  it("a stage after one the viewer is blind on cannot be decided either", async () => {
    const s = await seed([completed(0, { secondRating: "requested", decision: "proceed", decisionAt: new Date(), decisionBy: "first@example.com" }), completed(1)]);
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    expect((await decide(db, s.ids[1]!, "recruiter_advance", "blind@example.com", { userId: "u-blind" })).ok).toBe(false);
    expect((await decide(db, s.ids[1]!, "recruiter_hold", "first@example.com", { userId: "u-first" })).ok).toBe(true);
  });

  it("clearing a decision and closing the application are refused the same way", async () => {
    const s = await seed([completed(0, { secondRating: "requested", decision: "hold", decisionAt: new Date(), decisionBy: "first@example.com" })]);
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    expect((await decide(db, s.ids[0]!, "recruiter_clear_decision", "blind@example.com", { userId: "u-blind" })).ok).toBe(false);
    expect(await decisionOf(s.ids[0]!)).toBe("hold");
    expect((await closeApplication(db, s.ids[0]!, "blind@example.com", { userId: "u-blind" })).ok).toBe(false);
    expect((await db.select().from(applications).where(eq(applications.id, s.appId)))[0]!.status).toBe("active");
  });

  it("race: parallel decisions by a blind rater all refuse; once the second rating is done the same person is not blind and decides", async () => {
    const s = await seed([completed(0, { secondRating: "requested" })]);
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    const attempts = await Promise.all([
      decide(db, s.ids[0]!, "recruiter_advance", "blind@example.com", { userId: "u-blind" }),
      decide(db, s.ids[0]!, "recruiter_reject", "blind@example.com", { userId: "u-blind", confirmed: true }),
      decide(db, s.ids[0]!, "recruiter_hold", "blind@example.com", { userId: "u-blind" }),
    ]);
    expect(attempts.every((a) => !a.ok)).toBe(true);
    expect(await decisionOf(s.ids[0]!)).toBeNull();
    await db.update(candidates).set({ secondRating: "done" }).where(eq(candidates.id, s.ids[0]!));
    expect((await decide(db, s.ids[0]!, "recruiter_hold", "blind@example.com", { userId: "u-blind" })).ok).toBe(true);
  });

  it("through the real actions and the legacy wrapper: refused, nothing written", async () => {
    await signIn(); // the bootstrap administrator did not rate
    const s = await seed([completed(0, { secondRating: "requested" })]);
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    for (const act of [advanceStage, holdStage, shortlistStage]) expect(await act(s.ids[0]!)).toEqual({ ok: false, error: CANNOT_DECIDE_STAGE });
    expect(await rejectStage(s.ids[0]!, { confirmed: true })).toEqual({ ok: false, error: CANNOT_DECIDE_STAGE });
    expect(await decisionOf(s.ids[0]!)).toBeNull();
    await setDecision(s.ids[0]!, "reject"); // the legacy wrapper refuses silently on a multi-stage session
    expect(await decisionOf(s.ids[0]!)).toBeNull();
  });
});

describe("reschedule: old link dead, stage 'unsent', one new calendar event on re-send", () => {
  async function scheduled(extra: Partial<Row> = {}) {
    const now = Date.now();
    const token = generateToken();
    const s = await seed([completed(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, tokenHash: hashToken(token), linkIssuedAt: new Date(now - H), openAt: new Date(now - H), closeAt: new Date(now + 4 * H), ...extra }]);
    return { ...s, token, id: s.ids[1]! };
  }
  const live = (id: string) => db.select().from(calendarEvents).where(and(eq(calendarEvents.candidateId, id), isNull(calendarEvents.cancelledAt)));
  const all = (id: string) => db.select().from(calendarEvents).where(eq(calendarEvents.candidateId, id));
  const oldEvent = (id: string) => db.insert(calendarEvents).values({ id: `ev${id}`, candidateId: id, provider: "lark", eventId: "e-old", calendarId: "c1", startsAt: new Date(), endsAt: new Date(), timeZone: "UTC", createdAt: new Date() });

  it("cancels the old event, leaves no live event, kills the old link, shows 'unsent' and next action send_link", async () => {
    const cancel = vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    const s = await scheduled();
    await oldEvent(s.id);
    const now = Date.now();
    expect(await rescheduleStageRow(db, s.id, now - 60_000, now + 6 * H, "r@example.com")).toEqual({ ok: true });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(await live(s.id)).toHaveLength(0);
    expect(await all(s.id)).toHaveLength(1);
    expect(await consumeInvite(db, s.token)).toMatchObject({ ok: false });
    const [row] = await db.select().from(candidates).where(eq(candidates.id, s.id));
    expect(row!.linkIssuedAt).toBeNull();
    expect(row!.tokenHash).not.toBe(hashToken(s.token));
    expect(row!.closeAt!.getTime()).toBe(now + 6 * H);
    const view = await getApplicationView(db, s.appId, { email: ENV_EMAIL, userId: null });
    expect(view!.stages[1]!.linkState).toBe("unsent");
    expect(view!.nextAction).toBe("send_link");
  });

  it("sendNextLink({ via: 'calendar' }) then creates exactly one new event and a link that works; a second send creates none", async () => {
    await signIn();
    vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    vi.spyOn(CALENDARS.lark, "missing").mockReturnValue([]);
    const schedule = vi.spyOn(CALENDARS.lark, "schedule").mockResolvedValue({ provider: "lark", eventId: "e-new", calendarId: "c1" } as never);
    const s = await scheduled();
    await oldEvent(s.id);
    const now = Date.now();
    expect((await rescheduleStage(s.id, now - 60_000, now + 6 * H)).ok).toBe(true);
    const sent = await sendNextLink(s.id, { via: "calendar" });
    expect(sent.ok).toBe(true);
    expect(schedule).toHaveBeenCalledTimes(1);
    const events = await live(s.id);
    expect(events).toHaveLength(1);
    expect(events[0]!.eventId).toBe("e-new");
    const token = sent.ok && sent.link ? sent.link.split("/i/")[1]! : "";
    expect(token).not.toBe(s.token);
    expect((await consumeInvite(db, token)).ok).toBe(true);
    expect((await sendNextLink(s.id, { via: "calendar" })).ok).toBe(false);
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(await live(s.id)).toHaveLength(1);
  });

  it("a missed stage rescheduled into an open window is 'unsent' too", async () => {
    const now = Date.now();
    const s = await scheduled({ openAt: new Date(now - 3 * H), closeAt: new Date(now - H), missedAt: new Date(now - H) });
    expect((await rescheduleStageRow(db, s.id, now - 1000, now + 3 * H, "r@example.com")).ok).toBe(true);
    const view = await getApplicationView(db, s.appId, { email: ENV_EMAIL, userId: null });
    expect(view!.stages[1]!.linkState).toBe("unsent");
    expect(view!.nextAction).toBe("send_link");
  });
});

describe("round 3: sendNextLink does not need the window to be open now", () => {
  const live = (id: string) => db.select().from(calendarEvents).where(and(eq(calendarEvents.candidateId, id), isNull(calendarEvents.cancelledAt)));
  const FUTURE = () => ({ openAt: new Date(Date.now() + 2 * 24 * H), closeAt: new Date(Date.now() + 2 * 24 * H + 4 * H) });
  const proceeded = () => completed(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" });

  it("before the window, in gated and in scheduled mode: the link is issued ('waiting_window'), the candidate gets not_open_yet with openAt until then, then it opens", async () => {
    await signIn();
    for (const mode of ["gated", "scheduled"] as const) {
      const w = FUTURE();
      const s = await seed([proceeded(), { stageIndex: 1, ...w }], { mode });
      const sent = await sendNextLink(s.ids[1]!);
      expect(sent.ok, mode).toBe(true);
      const token = sent.link!.split("/i/")[1]!;
      const view = await getApplicationView(db, s.appId, { email: ENV_EMAIL, userId: null });
      expect(view!.stages[1]!.linkState, mode).toBe("waiting_window");
      expect(await consumeInvite(db, token), mode).toMatchObject({ ok: false, reason: "not_open_yet", openAt: w.openAt.getTime() });
      // the window arrives
      await db.update(candidates).set({ openAt: new Date(Date.now() - 1000) }).where(eq(candidates.id, s.ids[1]!));
      expect((await consumeInvite(db, token)).ok, mode).toBe(true);
    }
  });

  it("is refused for a stage whose predecessor has not been proceeded ('not approved'), and nothing is issued", async () => {
    await signIn();
    for (const pred of [completed(0), completed(0, { decision: "hold", decisionAt: new Date(), decisionBy: "r" })]) {
      const s = await seed([pred, { stageIndex: 1, ...FUTURE() }], { mode: "scheduled" });
      const r = await sendNextLink(s.ids[1]!);
      expect(r.ok).toBe(false);
      expect(r.link).toBeUndefined();
      expect(r.error).toMatch(/not approved|not been advanced/i);
      expect((await db.select().from(candidates).where(eq(candidates.id, s.ids[1]!)))[0]!.linkIssuedAt).toBeNull();
    }
  });

  it("is refused for a cancelled stage, a closed window and an ended application", async () => {
    await signIn();
    const cancelled = await seed([proceeded(), { stageIndex: 1, ...FUTURE(), cancelledAt: new Date() }]);
    expect((await sendNextLink(cancelled.ids[1]!)).ok).toBe(false);
    const closed = await seed([proceeded(), { stageIndex: 1, openAt: new Date(Date.now() - 3 * H), closeAt: new Date(Date.now() - H) }]);
    expect((await sendNextLink(closed.ids[1]!)).ok).toBe(false);
    const rejected = await seed([proceeded(), { stageIndex: 1, ...FUTURE() }], { status: "rejected" });
    expect((await sendNextLink(rejected.ids[1]!)).ok).toBe(false);
  });

  it("reschedule into the FUTURE, then re-send by calendar: exactly one new event for the new window, old link dead, candidate gets 425 until openAt", async () => {
    await signIn();
    const cancel = vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    vi.spyOn(CALENDARS.lark, "missing").mockReturnValue([]);
    const schedule = vi.spyOn(CALENDARS.lark, "schedule").mockResolvedValue({ provider: "lark", eventId: "e-new", calendarId: "c1" } as never);
    const now = Date.now();
    const oldToken = generateToken();
    const s = await seed([proceeded(), { stageIndex: 1, tokenHash: hashToken(oldToken), linkIssuedAt: new Date(now - H), openAt: new Date(now - H), closeAt: new Date(now + 4 * H) }], { mode: "scheduled" });
    await db.insert(calendarEvents).values({ id: `ev${s.ids[1]}`, candidateId: s.ids[1]!, provider: "lark", eventId: "e-old", calendarId: "c1", startsAt: new Date(), endsAt: new Date(), timeZone: "UTC", createdAt: new Date() });
    const openAt = now + 3 * 24 * H;
    expect((await rescheduleStage(s.ids[1]!, openAt, openAt + 5 * H)).ok).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(await live(s.ids[1]!)).toHaveLength(0);
    expect(await consumeInvite(db, oldToken)).toMatchObject({ ok: false });

    const sent = await sendNextLink(s.ids[1]!, { via: "calendar" });
    expect(sent.ok).toBe(true);
    expect(schedule).toHaveBeenCalledTimes(1);
    expect((schedule.mock.calls[0]![0] as { start: Date }).start.getTime()).toBe(openAt); // the new window, not the old one
    expect(await live(s.ids[1]!)).toHaveLength(1);
    const token = sent.link!.split("/i/")[1]!;
    expect(await consumeInvite(db, token)).toMatchObject({ ok: false, reason: "not_open_yet", openAt });
    expect((await sendNextLink(s.ids[1]!, { via: "calendar" })).ok).toBe(false); // issue-once
    expect(schedule).toHaveBeenCalledTimes(1);
  });
});

describe("round 3: meetingPlatformCount", () => {
  it("counts distinct meeting providers; a meeting stage without a provider is one unknown platform; 0 with no meeting stage", async () => {
    const meeting = (id: string, provider?: "zoom" | "meet" | "teams"): StageDef => ({ id, title: id, roundIds: ["x"], kind: "meeting", ...(provider ? { provider } : {}), lengthMin: 30 } as StageDef);
    const count = async (plan: StageDef[]) => {
      const s = await seed(plan.map((_, i) => ({ stageIndex: i })), {}, plan);
      return (await loadStageContext(db, { id: s.ids[0]! }))!;
    };
    expect(await count(PLAN)).toMatchObject({ meetingPlatformCount: 0, hasMeetingStage: false });
    expect(await count([PLAN[0]!, meeting("m1", "zoom")])).toMatchObject({ meetingPlatformCount: 1, hasMeetingStage: true });
    expect((await count([meeting("m1", "zoom"), meeting("m2", "zoom"), PLAN[0]!])).meetingPlatformCount).toBe(1);
    expect((await count([meeting("m1", "zoom"), meeting("m2", "teams"), meeting("m3", "meet")])).meetingPlatformCount).toBe(3);
    expect((await count([meeting("m1"), meeting("m2"), PLAN[0]!])).meetingPlatformCount).toBe(1);
    expect((await count([meeting("m1"), meeting("m2", "zoom")])).meetingPlatformCount).toBe(2);
  });
});

describe("D-S1: meeting consent withdrawal is stage-scoped; every other withdrawal erases the application", () => {
  const consent = (token: string, ip: string) =>
    consentPost(new Request("http://localhost/api/meeting/consent", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ token, choice: "decline", noticeVersion: effectiveMeetingNoticeVersion() }) }));
  const withdraw = (token: string, ip: string) =>
    withdrawPost(new Request("http://localhost/api/interview/withdraw", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ token }) }));

  async function threeStages(stage2: Partial<Row> = {}) {
    const token = generateToken();
    const s = await seed(
      [
        completed(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }),
        { stageIndex: 1, kind: "meeting", meetingProvider: "zoom", status: "completed", completedAt: new Date(), transcriptImportedAt: new Date(), consentAt: new Date(), tokenHash: hashToken(token), tokenConsumedAt: new Date(), decision: "proceed", decisionAt: new Date(), decisionBy: "r", ...stage2 },
        { stageIndex: 2 },
      ],
      { mode: "scheduled" },
      MEETING_PLAN,
    );
    for (const id of s.ids) {
      await db.insert(turns).values({ candidateId: id, seq: 0, role: "candidate", roundId: "x", text: `words of ${id}`, tMs: 0 });
      await db.insert(reports).values({ candidateId: id, report: {}, createdAt: new Date() } as never).catch(() => undefined);
      await db.insert(calendarEvents).values({ id: `ev${id}`, candidateId: id, provider: "lark", eventId: `e${id}`, calendarId: "c1", startsAt: new Date(), endsAt: new Date(), timeZone: "UTC", createdAt: new Date() });
    }
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    await rate(s.ids[1]!, "first", "first@example.com", "u-first");
    return { ...s, token };
  }

  it("withdrawing meeting consent on stage 2 of 3: stage 1 untouched, stage 2 has no transcript or notes and says 'withdrawn', stage 3 cannot be proceeded, application kept, audit row", async () => {
    vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    const s = await threeStages();
    expect((await consent(s.token, "9.9.9.1")).status).toBe(200);
    const rows = await sessionsOf(s.appId);
    const [one, two, three] = [0, 1, 2].map((i) => rows.find((r) => r.stageIndex === i)!) as [(typeof rows)[number], (typeof rows)[number], (typeof rows)[number]];
    expect(one).toMatchObject({ name: "Sam Lee", note: "private note", decision: "proceed", deletedAt: null, cancelledAt: null, consentWithdrawnAt: null });
    expect(await db.select().from(turns).where(eq(turns.candidateId, s.ids[0]!))).toHaveLength(1);
    expect(await db.select().from(ratings).where(eq(ratings.candidateId, s.ids[0]!))).toHaveLength(1);
    expect(two).toMatchObject({ name: "Deleted candidate", email: "deleted@invalid", note: null });
    expect(two.cancelledAt).not.toBeNull();
    expect(two.consentWithdrawnAt).not.toBeNull(); // set in the same batch as the erasure
    expect(await db.select().from(turns).where(eq(turns.candidateId, s.ids[1]!))).toHaveLength(0);
    expect(await db.select().from(ratings).where(eq(ratings.candidateId, s.ids[1]!))).toHaveLength(0);
    expect(three.cancelledAt).not.toBeNull();
    expect((await decide(db, s.ids[2]!, "recruiter_advance", "r@example.com", { userId: null })).ok).toBe(false);
    expect((await decide(db, s.ids[1]!, "recruiter_advance", "r@example.com", { userId: null })).ok).toBe(false);
    const [app] = await db.select().from(applications).where(eq(applications.id, s.appId));
    expect(app).toMatchObject({ deletedAt: null, status: "active" });
    expect(app!.stages).not.toBeNull();
    // the audit row of the stage erasure sits under the application's one pseudonym
    expect((await db.select().from(auditLog)).some((a) => a.action === "candidate_data_deleted" && a.candidateId === applicationPseudonym(s.appId) && /transcript consent withdrawn/.test(a.detail ?? ""))).toBe(true);
    expect(await db.select().from(calendarEvents).where(and(inArray(calendarEvents.candidateId, [s.ids[1]!, s.ids[2]!]), isNull(calendarEvents.cancelledAt)))).toHaveLength(0);
    // what the candidate pages read
    expect(await loadStageContext(db, { id: s.ids[1]! })).toMatchObject({ meetingConsent: "withdrawn", hasMeetingStage: true });
    const ai = await loadStageContext(db, { id: s.ids[0]! });
    expect(ai).toMatchObject({ hasMeetingStage: true });
    expect(ai!.meetingConsent).toBeUndefined();
  });

  it("meetingConsent: pending, agreed and declined before any import (declined sets no withdrawn mark)", async () => {
    vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    const mk = async (extra: Partial<Row>) => (await threeStages({ status: "invited", completedAt: null, transcriptImportedAt: null, tokenConsumedAt: null, decision: null, decisionAt: null, decisionBy: null, consentAt: null, ...extra }));
    const pending = await mk({});
    expect(await loadStageContext(db, { id: pending.ids[1]! })).toMatchObject({ meetingConsent: "pending", hasMeetingStage: true });
    const agreed = await mk({ consentAt: new Date() });
    expect(await loadStageContext(db, { id: agreed.ids[1]! })).toMatchObject({ meetingConsent: "agreed" });
    const declined = await mk({});
    expect((await consent(declined.token, "9.9.9.4")).status).toBe(200);
    const [row] = await db.select().from(candidates).where(eq(candidates.id, declined.ids[1]!));
    expect(row!.consentDeclinedAt).not.toBeNull();
    expect(row!.consentWithdrawnAt).toBeNull();
    expect(await loadStageContext(db, { id: declined.ids[1]! })).toMatchObject({ meetingConsent: "declined" });
  });

  it("'Stop and delete my data' from the meeting page (withdraw by the stage's link) erases every stage; invariant 7 holds", async () => {
    const cancel = vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    const s = await threeStages();
    expect((await withdraw(s.token, "9.9.9.2")).status).toBe(200);
    expect(cancel).toHaveBeenCalledTimes(3);
    const rows = await sessionsOf(s.appId);
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.deletedAt, r.id).not.toBeNull();
      expect(r).toMatchObject({ name: "Deleted candidate", email: "deleted@invalid", note: null, purgeAfter: null, openAt: null, closeAt: null, consentWithdrawnAt: null });
      expect(r.tokenHash).not.toBe(hashToken(s.token));
    }
    expect(await db.select().from(calendarEvents).where(and(inArray(calendarEvents.candidateId, s.ids), isNull(calendarEvents.cancelledAt)))).toHaveLength(0);
    expect(await db.select().from(turns).where(inArray(turns.candidateId, s.ids))).toHaveLength(0);
    expect(await db.select().from(ratings).where(inArray(ratings.candidateId, s.ids))).toHaveLength(0);
    expect(await db.select().from(reports).where(inArray(reports.candidateId, s.ids))).toHaveLength(0);
    const [app] = await db.select().from(applications).where(eq(applications.id, s.appId));
    expect(app).toMatchObject({ stages: null, purgeAfter: null, idempotencyKey: null });
    expect(app!.deletedAt).not.toBeNull();
    const everything = JSON.stringify([await db.select().from(auditLog), rows, app]);
    expect(everything).not.toContain("sam.lee@example.com");
    expect(everything).not.toContain("Sam Lee");
    expect(everything).not.toContain("words of");
    expect((await withdraw(s.token, "9.9.9.3")).status).toBe(401);
  });

  it("withdraw by an EXPIRED meeting link still erases the whole application, is rate limited and audited; an erased link is refused", async () => {
    vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    const s = await threeStages({ status: "invited", completedAt: null, tokenConsumedAt: null, transcriptImportedAt: null, tokenExpiresAt: new Date(Date.now() - 3 * 24 * H) });
    expect((await consumeInvite(db, s.token)).ok).toBe(false); // the link no longer opens the interview
    expect((await withdraw(s.token, "9.9.9.5")).status).toBe(200);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
    expect((await db.select().from(auditLog)).some((a) => a.action === "candidate_data_deleted" && /link/.test(a.detail ?? ""))).toBe(true);
    expect((await db.select().from(rateLimits)).some((r) => r.key.startsWith("withdraw:ip:"))).toBe(true);
    expect((await withdraw(s.token, "9.9.9.5")).status).toBe(401);
  });

  it("round 3: after withdraw by stage 2's link of 3, stages 1-3 hold no name, email, token, transcript or ratings, and the applications row holds no personal data (client idempotency key included)", async () => {
    vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    const s = await threeStages();
    await db.update(applications).set({ idempotencyKey: "invite sam.lee@example.com Sam Lee 2026" }).where(eq(applications.id, s.appId));
    expect((await withdraw(s.token, "9.9.9.7")).status).toBe(200);
    const rows = await sessionsOf(s.appId);
    expect(rows).toHaveLength(3);
    const originalHashes = new Set(s.ids.map((id) => id));
    for (const r of rows) {
      expect(r.name).toBe("Deleted candidate");
      expect(r.email).toBe("deleted@invalid");
      expect(r.note).toBeNull();
      expect(r.tokenHash).not.toBe(hashToken(s.token));
      expect(r.sessionHash).toBeNull();
      expect(originalHashes.has(r.id)).toBe(true);
    }
    expect(await db.select().from(turns).where(inArray(turns.candidateId, s.ids))).toHaveLength(0);
    expect(await db.select().from(ratings).where(inArray(ratings.candidateId, s.ids))).toHaveLength(0);
    const [app] = await db.select().from(applications).where(eq(applications.id, s.appId));
    // every column of the applications row, as text: nothing but ids, status words and nulls
    expect(app!.idempotencyKey).toBeNull();
    expect(app!.stages).toBeNull();
    expect(app!.purgeAfter).toBeNull();
    expect(app!.closedAt).toBeNull();
    expect(JSON.stringify(app)).not.toMatch(/sam|lee|example\.com|invite /i);
    expect(JSON.stringify(rows)).not.toMatch(/sam\.lee|Sam Lee|words of/);
  });

  it("withdraw by an expired AI link erases the whole application too", async () => {
    const token = generateToken();
    const s = await seed([{ stageIndex: 0, tokenHash: hashToken(token), tokenExpiresAt: new Date(Date.now() - 24 * H) }, { stageIndex: 1 }]);
    expect((await withdraw(token, "9.9.9.6")).status).toBe(200);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });
});
