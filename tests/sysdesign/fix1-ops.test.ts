import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const afterState = vi.hoisted(() => ({ callbacks: [] as Array<() => unknown>, throws: false }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (fn: () => unknown) => {
    if (afterState.throws) throw new Error("after() was called outside a request scope");
    afterState.callbacks.push(fn);
  },
}));
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { saveSettings } from "@/app/dashboard/actions";
import { adjustInvite } from "@/app/dashboard/invites/actions";
import { auditLog, calendarEvents, candidates, settings, turns } from "@/lib/db/schema";
import { createInvite } from "@/lib/invite";
import { MAINTENANCE_STEPS, runMaintenance } from "@/lib/maintenance";
import { maybeRunMaintenance, triggerMaintenance } from "@/lib/maintenance-trigger";
import { CALENDARS, retryCancellations, sendInvitation, updateInvitations } from "@/lib/meetings/calendar";
import { proxy } from "@/proxy";
import { candidateRow } from "../helpers/app-db";
import { fd } from "../helpers/form";
import { DAY, db, email, invite, signIn, useOpsWorld } from "./fix1-ops-world";

useOpsWorld();
beforeEach(() => {
  afterState.callbacks = [];
  afterState.throws = false;
});

describe("M3 + m6: adjustInvite", () => {
  it("refuses a reopened interview: it is invited again but already has a start time", async () => {
    await signIn();
    const { candidate } = await invite();
    await db.update(candidates).set({ startedAt: new Date(Date.now() - 600_000), completedAt: new Date() }).where(eq(candidates.id, candidate.id));
    expect(await adjustInvite(null, fd({ candidateId: candidate.id, timeFactor: "200" }))).toMatchObject({ ok: false, error: expect.stringMatching(/already started/i) });
    expect((await candidateRow(db, candidate.id)).timeFactor).toBe(100);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.candidateId, candidate.id), eq(auditLog.action, "invite_adjusted")))).toHaveLength(0);
  });
});

describe("m2: calendar audit rows name the acting person", () => {
  const text = { title: "t", description: "d", joinUrl: "https://example.com/x" };
  const actorsFor = async (id: string, action: string) => (await db.select().from(auditLog).where(and(eq(auditLog.candidateId, id), eq(auditLog.action, action as never)))).map((r) => r.actor);
  const nextHour = () => ({ start: new Date(), end: new Date(Date.now() + 3_600_000), timeZone: "UTC" });

  it("sending and updating an invitation record the person who did it", async () => {
    const { candidate } = await invite();
    vi.spyOn(CALENDARS.google, "schedule").mockResolvedValue({ provider: "google", eventId: "e1", calendarId: "c1" });
    const update = vi.spyOn(CALENDARS.google, "update").mockResolvedValue(undefined);
    expect(await sendInvitation(db, { provider: "google", candidate, text, when: nextHour(), actor: "ana@example.com" })).toEqual({ ok: true });
    expect(await actorsFor(candidate.id, "calendar_invite_sent")).toEqual(["ana@example.com"]);
    expect(await updateInvitations(db, candidate, text, "ana@example.com")).toEqual([]);
    expect(update).toHaveBeenCalled();
    expect(await actorsFor(candidate.id, "calendar_invite_updated")).toEqual(["ana@example.com"]);
  });

  it("a failed send is also attributed to the person", async () => {
    const { candidate } = await invite();
    vi.spyOn(CALENDARS.google, "schedule").mockRejectedValue(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await sendInvitation(db, { provider: "google", candidate, text, when: nextHour(), actor: "ana@example.com" })).ok).toBe(false);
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
    expect(line).not.toContain("xxxxxxxx");
    triggerMaintenance("recruiter");
    expect(logged).toHaveBeenCalledTimes(1);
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
  const purge = async (id: string) => (await candidateRow(db, id)).purgeAfter?.getTime() ?? null;
  const retention = (retentionDays: number) => db.update(settings).set({ retentionDays }).where(eq(settings.id, 1));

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
    await retention(30);
    const c = await seed();
    const soonBefore = await purge(c.soon.id);
    const res = await saveSettings(null, form(10));
    expect(res.ok).toBe(true);
    expect(await purge(c.unstarted.id)).toBe(c.unstarted.tokenExpiresAt.getTime() + 10 * DAY);
    expect(await purge(c.done.id)).toBe(c.completedAt.getTime() + 10 * DAY);
    expect(await purge(c.soon.id)).toBe(soonBefore);
    expect(await purge(c.none.id)).toBe(c.none.tokenExpiresAt.getTime() + 10 * DAY);
    expect(await purge(c.gone.id)).toBeNull();
    expect(res.message).toMatch(/earlier/i);
    const detail = (await db.select().from(auditLog).where(eq(auditLog.action, "settings_updated"))).at(-1)!.detail ?? "";
    expect(detail).toContain("retention 10 days");
  });

  it("the message says how many existing dates moved", async () => {
    await signIn();
    await retention(30);
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.jobId, "job1"));
    await seed();
    const res = await saveSettings(null, form(10));
    expect(res.message).toMatch(/\b3 existing\b/);
  });

  it("a raise, or the same value, does not extend existing dates", async () => {
    await signIn();
    await retention(10);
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
    await retention(30);
    const c = await seed();
    const before = await purge(c.unstarted.id);
    expect((await saveSettings(null, form(0))).ok).toBe(false);
    expect(await purge(c.unstarted.id)).toBe(before);
  });
});
