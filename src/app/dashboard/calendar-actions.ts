"use server";

import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { jobs, settings } from "@/lib/db/schema";
import { logError } from "@/lib/log";
import { suggestSlots, conflictsWith } from "@/lib/meetings/availability";
import { activeCalendar, CALENDARS, organizerEmail } from "@/lib/meetings/calendar";
import { clearLarkPerson, getLarkPerson } from "@/lib/meetings/lark-identity";

export type Availability =
  /** This calendar cannot tell, or none is connected: show nothing. */
  | { state: "unknown" }
  | { state: "free" }
  /** Times are ISO strings. Only when the person is busy, never what with. */
  | { state: "busy"; conflicts: { start: string; end: string }[]; suggestions: string[] }
  | { state: "error"; message: string };

const DAY = 24 * 3600_000;

const zoneOk = (tz: unknown): string => {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
};

/**
 * Is the person whose calendar the invitation goes on free at this time? Reads busy times only (no titles) and
 * never throws: a calendar that is down just means no answer, and the recruiter can still send the invitation.
 */
export async function checkAvailabilityAction(input: { jobId: string; startsAt: string; timeFactor: number; timeZone: string }): Promise<Availability> {
  await requireRecruiter();
  const start = new Date(String(input?.startsAt ?? ""));
  if (Number.isNaN(start.getTime()) || start.getTime() < Date.now() - 5 * 60_000 || start.getTime() > Date.now() + 365 * DAY) return { state: "unknown" };
  const factor = Number.isFinite(input.timeFactor) ? Math.min(300, Math.max(100, Math.round(input.timeFactor))) : 100;
  try {
    const db = await getDb();
    const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
    const provider = activeCalendar(cfg?.calendarProvider);
    const adapter = provider ? CALENDARS[provider] : null;
    if (!provider || !adapter?.busy) return { state: "unknown" };
    const [job] = await db.select({ lengthMinutes: jobs.lengthMinutes }).from(jobs).where(eq(jobs.id, String(input.jobId)));
    if (!job) return { state: "unknown" };
    // The same length the invitation will have: the job's, with this person's extra time, plus five minutes.
    const minutes = Math.round((job.lengthMinutes * factor) / 100) + 5;
    const end = new Date(start.getTime() + minutes * 60_000);
    const mine = provider === "lark" ? await getLarkPerson() : null;
    const who = mine ? { id: mine.id } : { email: organizerEmail() };
    const busy = await adapter.busy(who, new Date(start.getTime() - DAY), new Date(start.getTime() + 8 * DAY));
    const clash = conflictsWith(busy, start, end);
    if (clash.length === 0) return { state: "free" };
    const suggestions = suggestSlots({ busy, from: new Date(end.getTime()), days: 7, minutes, timeZone: zoneOk(input.timeZone) });
    return {
      state: "busy",
      conflicts: clash.slice(0, 3).map((c) => ({ start: c.start.toISOString(), end: c.end.toISOString() })),
      suggestions: suggestions.map((s) => s.toISOString()),
    };
  } catch (e) {
    logError("calendar.availability", e);
    return { state: "error", message: "The calendar could not be checked. You can still send the invitation." };
  }
}

/** "Not you?": forgets the Lark account connected on this device. The person's own calendar is untouched. */
export async function disconnectCalendarAccountAction(): Promise<void> {
  const who = await requireRecruiter();
  const person = await getLarkPerson(who.sessionId);
  await clearLarkPerson();
  if (person) await audit(await getDb(), { actor: who.email, action: "calendar_account_disconnected", detail: `lark: ${person.name}` }).catch((e) => logError("lark.audit", e));
}
