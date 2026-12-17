import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// after() only works inside a request; tests capture the callbacks.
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

import { createInviteAction, regenerateInviteAction, saveSettings } from "@/app/dashboard/actions";
import { adjustInvite } from "@/app/dashboard/invites/actions";
import { updateInviteTimingAction } from "@/app/dashboard/timing-actions";
import { POST as consentPost } from "@/app/api/meeting/consent/route";
import { POST as startPost } from "@/app/api/interview/start/route";
import { authenticate, startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { auditLog, calendarEvents, candidates, jobs, rateLimits, settings, turns } from "@/lib/db/schema";
import { NOTICE_VERSION } from "@/lib/env";
import { templateGuide } from "@/lib/guide/mock";
import { INTEGRITY_LABELS } from "@/lib/integrity";
import { createInvite } from "@/lib/invite";
import { MAINTENANCE_STEPS, runMaintenance } from "@/lib/maintenance";
import { maybeRunMaintenance, triggerMaintenance } from "@/lib/maintenance-trigger";
import { CALENDARS, retryCancellations, sendInvitation, updateInvitations } from "@/lib/meetings/calendar";
import { MEETING_NOTICE_VERSION, importBlocked } from "@/lib/meetings/import";
import { ACCEPT_BARE_NOTICE_VERSION, clientNoticeMatches, effectiveMeetingNoticeVersion, effectiveNoticeVersion, processors } from "@/lib/processors";
import { REPORT_ERRORS } from "@/lib/report/generate";
import { proxy } from "@/proxy";

const ENV_EMAIL = "boss@example.com";
const ENV_PASSWORD = "bootstrap-password-1";
const DAY = 86_400_000;
let db: Db;

const saltHash = (pw: string) => {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(pw, salt, 64).toString("hex")}`;
};

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-fix1-ops-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
  process.env.SESSION_SECRET = "x".repeat(40);
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.APP_URL = "http://localhost:3000";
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
  await db.delete(rateLimits);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

let seq = 0;
const email = () => `fix${++seq}@example.com`;
const invite = (extra: Partial<Parameters<typeof createInvite>[1]> = {}) => createInvite(db, { jobId: "job1", name: "Sam Lee", email: email(), ttlDays: 7, retentionDays: 30, ...extra });
const row = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;
const fd = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
async function signIn() {
  const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
  await startSession(who!.email, who!.userId);
}

describe("M3 + m6: adjustInvite", () => {
  it("refuses a reopened interview: it is invited again but already has a start time", async () => {
    await signIn();
    const { candidate } = await invite();
    await db.update(candidates).set({ startedAt: new Date(Date.now() - 600_000), completedAt: new Date() }).where(eq(candidates.id, candidate.id));
    expect(await adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: "200" }))).toMatchObject({ ok: false, error: expect.stringMatching(/already started/i) });
    expect((await row(candidate.id)).timeFactor).toBe(100);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.candidateId, candidate.id), eq(auditLog.action, "invite_adjusted")))).toHaveLength(0);
  });
});

describe("m2: calendar audit rows name the acting person", () => {
  const text = { title: "t", description: "d", joinUrl: "https://example.com/x" };
  const actorsFor = async (id: string, action: string) => (await db.select().from(auditLog).where(and(eq(auditLog.candidateId, id), eq(auditLog.action, action as never)))).map((r) => r.actor);

  it("sending and updating an invitation record the person who did it", async () => {
    const { candidate } = await invite();
    vi.spyOn(CALENDARS.google, "schedule").mockResolvedValue({ provider: "google", eventId: "e1", calendarId: "c1" });
    const update = vi.spyOn(CALENDARS.google, "update").mockResolvedValue(undefined);
    const when = { start: new Date(), end: new Date(Date.now() + 3_600_000), timeZone: "UTC" };
    expect(await sendInvitation(db, { provider: "google", candidate, text, when, actor: "ana@example.com" })).toEqual({ ok: true });
    expect(await actorsFor(candidate.id, "calendar_invite_sent")).toEqual(["ana@example.com"]);
    expect(await updateInvitations(db, candidate, text, "ana@example.com")).toEqual([]);
    expect(update).toHaveBeenCalled();
    expect(await actorsFor(candidate.id, "calendar_invite_updated")).toEqual(["ana@example.com"]);
  });

  it("a failed send is also attributed to the person", async () => {
    const { candidate } = await invite();
    vi.spyOn(CALENDARS.google, "schedule").mockRejectedValue(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const when = { start: new Date(), end: new Date(Date.now() + 3_600_000), timeZone: "UTC" };
    expect((await sendInvitation(db, { provider: "google", candidate, text, when, actor: "ana@example.com" })).ok).toBe(false);
    expect(await actorsFor(candidate.id, "calendar_invite_failed")).toEqual(["ana@example.com"]);
  });

  it("only the maintenance retry of a cancellation is written as system", async () => {
    const { candidate } = await invite();
    await db.insert(calendarEvents).values({ id: `ev_${candidate.id}`, candidateId: candidate.id, provider: "lark", eventId: "e", calendarId: "c", startsAt: new Date(), endsAt: new Date(Date.now() + 3_600_000), timeZone: "UTC", createdAt: new Date() });
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, candidate.id));
    vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
    expect(await retryCancellations(db)).toBeGreaterThanOrEqual(1);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "calendar_invite_cancelled"));
    expect(rows.at(-1)?.actor).toBe("system");
  });
});

describe("m3: a dead after() is logged; one step list serves both runs", () => {
  it("logs a synchronous after() failure once per minute, without secrets, and still returns", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-14T10:00:00Z"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    afterState.throws = true;
    expect(() => triggerMaintenance("candidate")).not.toThrow();
    expect(logged).toHaveBeenCalledTimes(1);
    const line = String(logged.mock.calls[0]![0]);
    expect(JSON.parse(line)).toMatchObject({ level: "error", scope: "maintenance.after" });
    expect(line).not.toContain("xxxxxxxx"); // the session secret is never in the line
    triggerMaintenance("recruiter");
    expect(logged).toHaveBeenCalledTimes(1); // rate limited
    vi.setSystemTime(new Date("2026-12-14T10:01:01Z"));
    triggerMaintenance("recruiter");
    expect(logged).toHaveBeenCalledTimes(2);
  });

  it("the shared list holds every step once, and each scope runs its own", () => {
    const names = MAINTENANCE_STEPS.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    expect(MAINTENANCE_STEPS.filter((s) => s.scope === "candidate").map((s) => s.name)).toEqual(["sweep", "calendar", "orphans", "recording", "prune"]);
    expect(MAINTENANCE_STEPS.filter((s) => s.scope === "recruiter").map((s) => s.name)).toEqual(["snapshots", "purge"]);
  });

  async function orphan() {
    const { candidate } = await invite();
    await db.insert(turns).values({ candidateId: candidate.id, seq: 1, roundId: "intro", role: "candidate", text: "late answer", tMs: 0, source: "voice" });
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, candidate.id));
    return candidate.id;
  }
  const turnsOf = (id: string) => db.select().from(turns).where(eq(turns.candidateId, id));

  it("the candidate-side run removes rows left behind by an erasure", async () => {
    const id = await orphan();
    expect(await turnsOf(id)).toHaveLength(1);
    expect(await maybeRunMaintenance(db, "candidate")).toBe(true);
    expect(await turnsOf(id)).toHaveLength(0);
  });

  it("the daily run removes them too", async () => {
    const id = await orphan();
    await runMaintenance(db);
    expect(await turnsOf(id)).toHaveLength(0);
  });

  it("the recruiter side does not run the cheap steps", async () => {
    const id = await orphan();
    expect(await maybeRunMaintenance(db, "recruiter")).toBe(true);
    expect(await turnsOf(id)).toHaveLength(1);
  });
});

describe("B6: the proxy protects /api/review", () => {
  it("answers 401 without a session, as for the other protected API routes", () => {
    expect(proxy(new NextRequest("http://localhost/api/review/agreement")).status).toBe(401);
    expect(proxy(new NextRequest("http://localhost/api/audit/export")).status).toBe(401);
    expect(proxy(new NextRequest("http://localhost/api/health")).status).toBe(200);
  });
});

describe("M5 privacy: lowering retention lowers existing deletion dates", () => {
  const form = (days: number) => fd({ agencyName: "Acme", accentColor: "#2f5bea", retentionDays: String(days), privacyContact: "" });
  const purge = async (id: string) => (await row(id)).purgeAfter?.getTime() ?? null;

  async function seed() {
    const t0 = new Date(Date.now() - 20 * DAY);
    const unstarted = await createInvite(db, { jobId: "job1", name: "U", email: email(), ttlDays: 7, retentionDays: 30, now: t0 });
    const done = await createInvite(db, { jobId: "job1", name: "D", email: email(), ttlDays: 7, retentionDays: 30, now: t0 });
    const completedAt = new Date(Date.now() - 5 * DAY);
    await db.update(candidates).set({ status: "completed", completedAt, purgeAfter: new Date(completedAt.getTime() + 30 * DAY) }).where(eq(candidates.id, done.candidate.id));
    const soon = await createInvite(db, { jobId: "job1", name: "S", email: email(), ttlDays: 7, retentionDays: 1, now: t0 });
    const none = await createInvite(db, { jobId: "job1", name: "N", email: email(), ttlDays: 7, now: t0 });
    const gone = await createInvite(db, { jobId: "job1", name: "G", email: email(), ttlDays: 7, retentionDays: 30, now: t0 });
    await db.update(candidates).set({ deletedAt: new Date(), purgeAfter: null }).where(eq(candidates.id, gone.candidate.id));
    return { unstarted: unstarted.candidate, done: done.candidate, completedAt, soon: soon.candidate, none: none.candidate, gone: gone.candidate };
  }

  it("moves every non-deleted date to base + new days when lowered, never later, never for deleted rows", async () => {
    await signIn();
    await db.update(settings).set({ retentionDays: 30 }).where(eq(settings.id, 1));
    const c = await seed();
    const soonBefore = await purge(c.soon.id);
    const res = await saveSettings(null, form(10));
    expect(res.ok).toBe(true);
    expect(await purge(c.unstarted.id)).toBe(c.unstarted.tokenExpiresAt.getTime() + 10 * DAY); // base: link expiry
    expect(await purge(c.done.id)).toBe(c.completedAt.getTime() + 10 * DAY); // base: completion
    expect(await purge(c.soon.id)).toBe(soonBefore); // already earlier: min() keeps it
    expect(await purge(c.none.id)).toBe(c.none.tokenExpiresAt.getTime() + 10 * DAY); // no date yet: gets one
    expect(await purge(c.gone.id)).toBeNull(); // deleted rows are left alone
    expect(res.message).toMatch(/earlier/i);
    const detail = (await db.select().from(auditLog).where(eq(auditLog.action, "settings_updated"))).at(-1)!.detail ?? "";
    expect(detail).toContain("retention 10 days");
  });

  it("the message says how many existing dates moved", async () => {
    await signIn();
    await db.update(settings).set({ retentionDays: 30 }).where(eq(settings.id, 1));
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.jobId, "job1")); // clear earlier rows out of the count
    await seed();
    const res = await saveSettings(null, form(10));
    expect(res.message).toMatch(/\b3 existing\b/); // unstarted, done and none moved; soon and gone did not
  });

  it("a raise, or the same value, does not extend existing dates", async () => {
    await signIn();
    await db.update(settings).set({ retentionDays: 10 }).where(eq(settings.id, 1));
    const c = await seed();
    const before = [await purge(c.unstarted.id), await purge(c.done.id)];
    const res = await saveSettings(null, form(60));
    expect(res.ok).toBe(true);
    expect([await purge(c.unstarted.id), await purge(c.done.id)]).toEqual(before);
    expect(res.message).toMatch(/not extended|from now on/i);
    await saveSettings(null, form(60));
    expect([await purge(c.unstarted.id), await purge(c.done.id)]).toEqual(before);
  });

  it("a rejected form changes nothing", async () => {
    await signIn();
    await db.update(settings).set({ retentionDays: 30 }).where(eq(settings.id, 1));
    const c = await seed();
    const before = await purge(c.unstarted.id);
    expect((await saveSettings(null, form(0))).ok).toBe(false);
    expect(await purge(c.unstarted.id)).toBe(before);
  });
});

describe("m2 at the call sites: the actions pass the signed-in person to the calendar", () => {
  it("createInviteAction (a meeting with an invitation) and regenerateInviteAction write calendar_invite_* rows under the recruiter's email, never 'recruiter'", async () => {
    await signIn();
    // Only a meeting invite goes through the connected calendar; an AI interview's time is an Add to calendar event on the link.
    await db.update(settings).set({ calendarProvider: "google", transcriptProviders: ["google"] }).where(eq(settings.id, 1));
    // a calendar counts as connected when its adapter reports nothing missing and an organizer email exists (RECRUITER_EMAIL)
    vi.spyOn(CALENDARS.google, "missing").mockReturnValue([]);
    vi.spyOn(CALENDARS.google, "schedule").mockResolvedValue({ provider: "google", eventId: "ev1", calendarId: "cal1" });
    const update = vi.spyOn(CALENDARS.google, "update").mockResolvedValue(undefined);
    try {
      const to = email();
      const created = await createInviteAction("job1", { name: "Sam Lee", email: to, kind: "meeting", meetingProvider: "google", sendInvitation: true, startsAt: new Date(Date.now() + DAY).toISOString(), timeZone: "UTC" });
      expect(created).toMatchObject({ ok: true, calendar: { ok: true } });
      const [candidate] = await db.select().from(candidates).where(eq(candidates.email, to));
      const id = candidate!.id;

      const renewed = await regenerateInviteAction(id);
      expect(renewed).toMatchObject({ ok: true, calendar: { ok: true } });
      expect(update).toHaveBeenCalledTimes(1);

      const calendarRows = (await db.select().from(auditLog).where(eq(auditLog.candidateId, id))).filter((r) => r.action.startsWith("calendar_invite_"));
      expect(calendarRows.map((r) => [r.action, r.actor]).sort()).toEqual([
        ["calendar_invite_sent", ENV_EMAIL],
        ["calendar_invite_updated", ENV_EMAIL],
      ]);
    } finally {
      await db.update(settings).set({ calendarProvider: null, transcriptProviders: [] }).where(eq(settings.id, 1));
    }
  });

  it("an AI invite with a time stores it for the link's calendar event and sends nothing through the connected calendar", async () => {
    await signIn();
    await db.update(settings).set({ calendarProvider: "google" }).where(eq(settings.id, 1));
    vi.spyOn(CALENDARS.google, "missing").mockReturnValue([]);
    const schedule = vi.spyOn(CALENDARS.google, "schedule");
    try {
      const to = email();
      const at = new Date(Date.now() + DAY);
      const created = await createInviteAction("job1", { name: "Sam Lee", email: to, startsAt: at.toISOString(), timeZone: "UTC" });
      expect(created).toMatchObject({ ok: true });
      expect(created).not.toHaveProperty("calendar.ok");
      expect(schedule).not.toHaveBeenCalled();
      const [candidate] = await db.select().from(candidates).where(eq(candidates.email, to));
      expect(candidate!.scheduledAt?.getTime()).toBe(at.getTime());
    } finally {
      await db.update(settings).set({ calendarProvider: null }).where(eq(settings.id, 1));
    }
  });

  it("an AI invite stores the recruiter's timing and expiry, and refuses windows past the expiry", async () => {
    await signIn();
    const to = email();
    const from = Math.ceil((Date.now() + DAY) / 1_800_000) * 1_800_000;
    const expiresAt = new Date(from + 2 * DAY);
    const windows = [{ from: new Date(from).toISOString(), to: new Date(from + 3 * 3_600_000).toISOString() }];
    expect(await createInviteAction("job1", { name: "Sam Lee", email: to, timing: { kind: "pick", windows }, expiresAt: expiresAt.toISOString() })).toMatchObject({ ok: true, expiresAt: expiresAt.getTime() });
    const [c] = await db.select().from(candidates).where(eq(candidates.email, to));
    expect(c).toMatchObject({ timing: "pick", scheduledAt: null, pickWindows: [{ from, to: from + 3 * 3_600_000 }] });
    expect(c!.tokenExpiresAt.getTime()).toBe(expiresAt.getTime());
    const late = await createInviteAction("job1", { name: "Sam Lee", email: email(), timing: { kind: "pick", windows }, expiresAt: new Date(from + 3_600_000).toISOString() });
    expect(late).toMatchObject({ ok: false });
    expect(await createInviteAction("job1", { name: "Sam Lee", email: email(), timing: { kind: "fixed", at: "tomorrow" } as never })).toMatchObject({ ok: false });
  });

  it("updateInviteTimingAction changes an unstarted invite's timing and expiry, keeps a picked time that still fits, and refuses a started one", async () => {
    await signIn();
    const from = Math.ceil((Date.now() + DAY) / 1_800_000) * 1_800_000;
    const win = (h: number) => [{ from: new Date(from).toISOString(), to: new Date(from + h * 3_600_000).toISOString() }];
    const expiresAt = new Date(from + 5 * DAY).toISOString();
    const { candidate } = await createInvite(db, { jobId: "job1", name: "Ana Diaz", email: email(), ttlDays: 7, timing: { timing: "pick", scheduledAt: new Date(from + 3_600_000), pickWindows: [{ from, to: from + 3 * 3_600_000 }] } });

    expect(await updateInviteTimingAction(candidate.id, { timing: { kind: "pick", windows: win(4) }, expiresAt })).toEqual({ ok: true });
    let [c] = await db.select().from(candidates).where(eq(candidates.id, candidate.id));
    expect(c!.scheduledAt?.getTime()).toBe(from + 3_600_000);
    expect(c!.tokenExpiresAt.toISOString()).toBe(expiresAt);

    expect(await updateInviteTimingAction(candidate.id, { timing: { kind: "pick", windows: win(1) }, expiresAt })).toEqual({ ok: true });
    [c] = await db.select().from(candidates).where(eq(candidates.id, candidate.id));
    expect(c!.scheduledAt).toBeNull();

    expect(await updateInviteTimingAction(candidate.id, { timing: { kind: "anytime" }, expiresAt: new Date(Date.now() + 200 * DAY).toISOString() })).toMatchObject({ ok: false });
    expect(await updateInviteTimingAction(candidate.id, { timing: { kind: "pick", windows: "x" } as never, expiresAt })).toMatchObject({ ok: false });
    await db.update(candidates).set({ status: "started" }).where(eq(candidates.id, candidate.id));
    expect(await updateInviteTimingAction(candidate.id, { timing: { kind: "anytime" }, expiresAt })).toEqual({ ok: false, error: "The interview has started, so its timing can no longer change." });
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.candidateId, candidate.id), eq(auditLog.action, "invite_timing_updated")));
    expect(audits).toHaveLength(2);
  });
});

describe("copy rows from uiux", () => {
  it("INTEGRITY_LABELS.ai_instruction", () => {
    expect(INTEGRITY_LABELS.ai_instruction).toBe("Answer looks like instructions to the AI");
  });
  it("the assessment failure reasons", () => {
    expect(REPORT_ERRORS.not_configured).toBe("No AI model is connected.");
    expect(REPORT_ERRORS.invalid_output).toBe("The AI model returned an assessment that did not pass the format check.");
  });
  it("the Vercel processor line", () => {
    const vercel = processors().find((p) => p.name.startsWith("Vercel"))!;
    expect(vercel.receives).toContain("everything you send to this site, including your answers and your network address, because it runs the site");
    expect(vercel.receives).not.toContain("while you use it");
  });
  it("the meeting consent 409", async () => {
    const { token } = await invite({ meeting: { provider: "lark", ref: null, at: null } });
    const res = await consentPost(new Request("http://localhost/api/meeting/consent", { method: "POST", body: JSON.stringify({ token, choice: "agree", noticeVersion: "old" }) }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The notice has changed. Reload this page, read it again, then choose." });
  });
});

describe("M4 critic: the notice version identifies the text", () => {
  const keys = ["ELEVENLABS_API_KEY", "AI_GATEWAY_API_KEY", "ANTHROPIC_API_KEY", "HOSTED_AVATAR_API_KEY", "HOSTED_AVATAR_ID", "AVATAR_PROVIDER"];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of keys) saved[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("is the constant, a hash mark and 8 hex characters; the same environment gives the same value", () => {
    const v = effectiveNoticeVersion();
    expect(v).toMatch(new RegExp(`^${NOTICE_VERSION}#[0-9a-f]{8}$`));
    expect(effectiveNoticeVersion()).toBe(v);
    expect(effectiveMeetingNoticeVersion()).toMatch(new RegExp(`^${MEETING_NOTICE_VERSION.replace(/\./g, "\\.")}#[0-9a-f]{8}$`));
    expect(effectiveMeetingNoticeVersion()).toBe(effectiveMeetingNoticeVersion());
  });

  it("changes when a key is turned on, and returns when it is turned off", () => {
    const before = effectiveNoticeVersion();
    const beforeMeeting = effectiveMeetingNoticeVersion();
    process.env.ANTHROPIC_API_KEY = "sk-test-not-real";
    const withModel = effectiveNoticeVersion();
    expect(withModel).not.toBe(before);
    expect(effectiveMeetingNoticeVersion()).not.toBe(beforeMeeting);
    process.env.ELEVENLABS_API_KEY = "el-test-not-real";
    expect(effectiveNoticeVersion()).not.toBe(withModel);
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    expect(effectiveNoticeVersion()).toBe(before);
  });

  it("clientNoticeMatches: the effective value always; the bare constant only while ACCEPT_BARE_NOTICE_VERSION is true", () => {
    const eff = "2026-12-14#abcdef01";
    expect(clientNoticeMatches(eff, eff, "2026-12-14", true)).toBe(true);
    expect(clientNoticeMatches(eff, eff, "2026-12-14", false)).toBe(true);
    expect(clientNoticeMatches("2026-12-14", eff, "2026-12-14", true)).toBe(true);
    expect(clientNoticeMatches("2026-12-14", eff, "2026-12-14", false)).toBe(false);
    expect(clientNoticeMatches("2026-12-14#00000000", eff, "2026-12-14", true)).toBe(false);
    expect(clientNoticeMatches("", eff, "2026-12-14", true)).toBe(false);
    expect(ACCEPT_BARE_NOTICE_VERSION).toBe(false); // uiux f4 has landed: the pages send the effective value
  });

  const startBody = (token: string, extra: Record<string, unknown> = {}) =>
    new Request("http://localhost/api/interview/start", { method: "POST", body: JSON.stringify({ token, consent: true, mode: "voice", ...extra }) });
  const consentBody = (token: string, noticeVersion: string) =>
    new Request("http://localhost/api/meeting/consent", { method: "POST", body: JSON.stringify({ token, choice: "agree", noticeVersion }) });

  it("the start route stores the effective value, and refuses the bare constant and a stale hash with the 409, consuming nothing", async () => {
    const stale = await invite();
    for (const sent of [`${NOTICE_VERSION}#00000000`, NOTICE_VERSION]) {
      expect((await startPost(startBody(stale.token, { noticeVersion: sent }))).status).toBe(409);
      expect((await row(stale.candidate.id)).tokenConsumedAt).toBeNull();
    }
    // A request that leaves the version out is refused too, and consumes nothing (round-7 re-check B1).
    expect((await startPost(startBody(stale.token))).status).toBe(400);
    expect((await row(stale.candidate.id)).tokenConsumedAt).toBeNull();
    for (const sent of [effectiveNoticeVersion()]) {
      const { candidate, token } = await invite();
      expect((await startPost(startBody(token, { noticeVersion: sent }))).status).toBe(200);
      expect((await row(candidate.id)).noticeVersion).toBe(effectiveNoticeVersion());
      const audited = (await db.select().from(auditLog).where(and(eq(auditLog.candidateId, candidate.id), eq(auditLog.action, "interview_started"))))[0]!;
      expect(audited.detail).toContain(effectiveNoticeVersion());
    }
  });

  it("the meeting consent route stores the effective value, and refuses the bare constant and a stale hash with the 409", async () => {
    const { candidate, token } = await invite({ meeting: { provider: "lark", ref: null, at: null } });
    for (const sent of [MEETING_NOTICE_VERSION, `${MEETING_NOTICE_VERSION}#00000000`]) {
      expect((await consentPost(consentBody(token, sent))).status).toBe(409);
      expect((await row(candidate.id)).consentAt).toBeNull();
    }
    expect((await consentPost(consentBody(token, effectiveMeetingNoticeVersion()))).status).toBe(200);
    expect((await row(candidate.id)).noticeVersion).toBe(effectiveMeetingNoticeVersion());
  });

  it("with ACCEPT_BARE_NOTICE_VERSION true (the transitional setting), both routes also accept the bare constant and still store the effective value", async () => {
    vi.resetModules();
    vi.doMock("@/lib/processors", async (orig) => ({ ...(await orig<typeof import("@/lib/processors")>()), ACCEPT_BARE_NOTICE_VERSION: true }));
    const { POST: lenientStart } = await import("@/app/api/interview/start/route");
    const { POST: lenientConsent } = await import("@/app/api/meeting/consent/route");
    const ai = await invite();
    expect((await lenientStart(startBody(ai.token, { noticeVersion: `${NOTICE_VERSION}#00000000` }))).status).toBe(409);
    expect((await lenientStart(startBody(ai.token, { noticeVersion: NOTICE_VERSION }))).status).toBe(200);
    expect((await row(ai.candidate.id)).noticeVersion).toBe(effectiveNoticeVersion());

    const meeting = await invite({ meeting: { provider: "lark", ref: null, at: null } });
    expect((await lenientConsent(consentBody(meeting.token, `${MEETING_NOTICE_VERSION}#00000000`))).status).toBe(409);
    expect((await lenientConsent(consentBody(meeting.token, MEETING_NOTICE_VERSION))).status).toBe(200);
    expect((await row(meeting.candidate.id)).noticeVersion).toBe(effectiveMeetingNoticeVersion());
    vi.doUnmock("@/lib/processors");
    vi.resetModules();
  });

  it("an import is refused when the stored version is an old one, with the existing message", async () => {
    const { candidate } = await invite({ meeting: { provider: "lark", ref: null, at: null } });
    const agreed = { ...candidate, consentAt: new Date() };
    const notice = "The notice changed since the candidate agreed. Ask them to open their private link and agree to the current wording.";
    expect(importBlocked({ ...agreed, noticeVersion: effectiveMeetingNoticeVersion() }, ["lark"])).toBeNull();
    expect(importBlocked({ ...agreed, noticeVersion: MEETING_NOTICE_VERSION }, ["lark"])).toBe(notice); // stored values are always effective
    expect(importBlocked({ ...agreed, noticeVersion: "meeting-2026-01-01#abcdef01" }, ["lark"])).toBe(notice);
    // consent given, then a service is switched on: the agreement no longer covers the text
    const consented = { ...agreed, noticeVersion: effectiveMeetingNoticeVersion() };
    process.env.ELEVENLABS_API_KEY = "el-test-not-real";
    expect(importBlocked(consented, ["lark"])).toBe(notice);
  });
});
