import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { createInviteAction, regenerateInviteAction } from "@/app/dashboard/actions";
import { updateInviteTimingAction } from "@/app/dashboard/timing-actions";
import { auditLog, candidates, settings } from "@/lib/db/schema";
import { createInvite } from "@/lib/invite";
import { CALENDARS } from "@/lib/meetings/calendar";
import { candidateRow } from "../helpers/app-db";
import { DAY, ENV_EMAIL, db, email, signIn, useOpsWorld } from "./fix1-ops-world";

useOpsWorld();

const byEmail = async (to: string) => (await db.select().from(candidates).where(eq(candidates.email, to)))[0]!;
const nextHalfHourAfterADay = () => Math.ceil((Date.now() + DAY) / 1_800_000) * 1_800_000;

describe("m2 at the call sites: the actions pass the signed-in person to the calendar", () => {
  it("createInviteAction (a meeting with an invitation) and regenerateInviteAction write calendar_invite_* rows under the recruiter's email, never 'recruiter'", async () => {
    await signIn();
    await db.update(settings).set({ calendarProvider: "google", transcriptProviders: ["google"] }).where(eq(settings.id, 1));
    vi.spyOn(CALENDARS.google, "missing").mockReturnValue([]);
    vi.spyOn(CALENDARS.google, "schedule").mockResolvedValue({ provider: "google", eventId: "ev1", calendarId: "cal1" });
    const update = vi.spyOn(CALENDARS.google, "update").mockResolvedValue(undefined);
    try {
      const to = email();
      const created = await createInviteAction("job1", { name: "Sam Lee", email: to, kind: "meeting", meetingProvider: "google", sendInvitation: true, startsAt: new Date(Date.now() + DAY).toISOString(), timeZone: "UTC" });
      expect(created).toMatchObject({ ok: true, calendar: { ok: true } });
      const { id } = await byEmail(to);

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
      expect((await byEmail(to)).scheduledAt?.getTime()).toBe(at.getTime());
    } finally {
      await db.update(settings).set({ calendarProvider: null }).where(eq(settings.id, 1));
    }
  });

  it("an AI invite stores the recruiter's timing and expiry, and refuses windows past the expiry", async () => {
    await signIn();
    const to = email();
    const from = nextHalfHourAfterADay();
    const expiresAt = new Date(from + 2 * DAY);
    const windows = [{ from: new Date(from).toISOString(), to: new Date(from + 3 * 3_600_000).toISOString() }];
    expect(await createInviteAction("job1", { name: "Sam Lee", email: to, timing: { kind: "pick", windows }, expiresAt: expiresAt.toISOString() })).toMatchObject({ ok: true, expiresAt: expiresAt.getTime() });
    const c = await byEmail(to);
    expect(c).toMatchObject({ timing: "pick", scheduledAt: null, pickWindows: [{ from, to: from + 3 * 3_600_000 }] });
    expect(c.tokenExpiresAt.getTime()).toBe(expiresAt.getTime());
    const late = await createInviteAction("job1", { name: "Sam Lee", email: email(), timing: { kind: "pick", windows }, expiresAt: new Date(from + 3_600_000).toISOString() });
    expect(late).toMatchObject({ ok: false });
    expect(await createInviteAction("job1", { name: "Sam Lee", email: email(), timing: { kind: "fixed", at: "tomorrow" } as never })).toMatchObject({ ok: false });
  });

  it("updateInviteTimingAction changes an unstarted invite's timing and expiry, keeps a picked time that still fits, and refuses a started one", async () => {
    await signIn();
    const from = nextHalfHourAfterADay();
    const win = (h: number) => [{ from: new Date(from).toISOString(), to: new Date(from + h * 3_600_000).toISOString() }];
    const expiresAt = new Date(from + 5 * DAY).toISOString();
    const { candidate } = await createInvite(db, { jobId: "job1", name: "Ana Diaz", email: email(), ttlDays: 7, timing: { timing: "pick", scheduledAt: new Date(from + 3_600_000), pickWindows: [{ from, to: from + 3 * 3_600_000 }] } });

    expect(await updateInviteTimingAction(candidate.id, { timing: { kind: "pick", windows: win(4) }, expiresAt })).toEqual({ ok: true });
    const kept = await candidateRow(db, candidate.id);
    expect(kept.scheduledAt?.getTime()).toBe(from + 3_600_000);
    expect(kept.tokenExpiresAt.toISOString()).toBe(expiresAt);

    expect(await updateInviteTimingAction(candidate.id, { timing: { kind: "pick", windows: win(1) }, expiresAt })).toEqual({ ok: true });
    expect((await candidateRow(db, candidate.id)).scheduledAt).toBeNull();

    expect(await updateInviteTimingAction(candidate.id, { timing: { kind: "anytime" }, expiresAt: new Date(Date.now() + 200 * DAY).toISOString() })).toMatchObject({ ok: false });
    expect(await updateInviteTimingAction(candidate.id, { timing: { kind: "pick", windows: "x" } as never, expiresAt })).toMatchObject({ ok: false });
    await db.update(candidates).set({ status: "started" }).where(eq(candidates.id, candidate.id));
    expect(await updateInviteTimingAction(candidate.id, { timing: { kind: "anytime" }, expiresAt })).toEqual({ ok: false, error: "The interview has started, so its timing can no longer change." });
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.candidateId, candidate.id), eq(auditLog.action, "invite_timing_updated")));
    expect(audits).toHaveLength(2);
  });
});
