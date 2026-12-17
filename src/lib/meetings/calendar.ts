import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, calendarEvents, candidates, type Candidate } from "@/lib/db/schema";
import { audit, candidatePseudonym } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { logError } from "@/lib/log";
import { googleCalendar } from "./google";
import { larkCalendar } from "./lark";
import { microsoftCalendar } from "./microsoft";
import { CalendarError, type CalendarAdapter, type CalendarProvider, type ScheduledEvent, type ScheduleInput } from "./types";

export const CALENDARS: Record<CalendarProvider, CalendarAdapter> = { lark: larkCalendar, google: googleCalendar, microsoft: microsoftCalendar };
export const CALENDAR_LABELS: Record<CalendarProvider, string> = { lark: "Lark Calendar", google: "Google Calendar", microsoft: "Outlook / Microsoft 365" };

type InviteCandidate = Pick<Candidate, "id" | "name" | "email" | "jobId">;
type InviteText = { title: string; description: string; joinUrl: string; joinLabel?: string };
type EventRow = typeof calendarEvents.$inferSelect;

/** The mailbox that owns invitations: a dedicated calendar account, or the recruiter's sign-in address. */
export const organizerEmail = () => process.env.CALENDAR_ORGANIZER_EMAIL?.trim() || process.env.RECRUITER_EMAIL?.trim() || "";

/** Required settings that are missing for a calendar, by name only. */
export function calendarMissing(provider: CalendarProvider): string[] {
  const missing = CALENDARS[provider].missing();
  if (!organizerEmail()) missing.push("CALENDAR_ORGANIZER_EMAIL");
  return missing;
}

/** The calendar the agency chose in Settings, if its credentials are present. */
export function activeCalendar(chosen: CalendarProvider | null | undefined): CalendarProvider | null {
  return chosen && calendarMissing(chosen).length === 0 ? chosen : null;
}

export type InviteKind = { kind: "ai" } | { kind: "meeting"; providerLabel: string; meetingUrl: string | null };

/** A meeting invite whose join link is the meeting ref when that ref is an https URL. */
export const meetingInvite = (providerLabel: string, ref: string | null | undefined): InviteKind => ({
  kind: "meeting",
  providerLabel,
  meetingUrl: ref && /^https:\/\/\S+$/.test(ref) ? ref : null,
});

/** The title, description and join link of an interview invitation. */
export function invitationText(input: { agencyName: string; jobTitle: string; link: string; minutes: number; invite: InviteKind }): { title: string; description: string; joinUrl: string; joinLabel: string } {
  const { agencyName, jobTitle, link, minutes, invite } = input;
  if (invite.kind === "ai") {
    return {
      title: `AI interview: ${jobTitle} (${agencyName})`,
      joinUrl: link,
      joinLabel: "Join the AI interview",
      description: [
        `Your interview for ${jobTitle} with ${agencyName}.`,
        `At the time below, open your private link on the device you will use. You need a microphone. The interview takes about ${minutes} minutes:`,
        link,
        "",
        "The interview is led by an AI interviewer. Before it starts, you will see how it works and what happens to your answers, and you decide whether to go ahead. A person at the agency makes every decision. The link is personal and starts one interview. Please do not share it.",
      ].join("\n"),
    };
  }
  return {
    title: `Interview with ${agencyName}: ${jobTitle}`,
    joinUrl: invite.meetingUrl ?? link,
    joinLabel: invite.meetingUrl ? "Join the meeting" : "Open your interview page",
    description: [
      `Your interview for ${jobTitle} with ${agencyName}, held on ${invite.providerLabel} with a member of our team.`,
      "",
      "Before the meeting, please open this private link. It explains how the meeting transcript would be used and lets you agree or decline:",
      link,
      ...(invite.meetingUrl ? ["", "Join the meeting:", invite.meetingUrl] : []),
      "",
      "A person makes every decision. Declining does not cancel your interview.",
    ].join("\n"),
  };
}

const inviteKey = (candidateId: string, start: Date) => `iv-${candidateId}-${start.getTime()}`;

const scheduledEvent = (ev: EventRow): ScheduledEvent => ({ provider: ev.provider, eventId: ev.eventId, calendarId: ev.calendarId });

/** The CalendarError message, or the fallback after logging any other error under `tag`. */
function failureMessage(error: unknown, fallback: string, tag: string): string {
  if (error instanceof CalendarError) return error.message;
  logError(tag, error);
  return fallback;
}

/** Sends and records a calendar invitation for a new link. Never throws; returns the error to show instead. */
export async function sendInvitation(
  db: Db,
  input: {
    provider: CalendarProvider;
    candidate: InviteCandidate;
    text: InviteText;
    when: { start: Date; end: Date; timeZone: string };
    actor?: string;
    /** The person signed in to the calendar system on this device. Without one, the configured organizer owns the event. */
    organizer?: { provider: CalendarProvider; id: string; name: string };
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = input.actor ?? "recruiter";
  const adapter = CALENDARS[input.provider];
  const mine = input.organizer && input.organizer.provider === input.provider ? input.organizer : undefined;
  const scheduleInput: ScheduleInput = {
    ...input.text,
    ...input.when,
    candidate: { name: input.candidate.name, email: input.candidate.email },
    organizerEmail: organizerEmail(),
    organizerId: mine ? mine.id : undefined,
    idempotencyKey: inviteKey(input.candidate.id, input.when.start),
  };
  let event: ScheduledEvent | null = null;
  try {
    event = await adapter.schedule(scheduleInput);
    await db.insert(calendarEvents).values({
      id: newId(),
      candidateId: input.candidate.id,
      provider: event.provider,
      eventId: event.eventId,
      calendarId: event.calendarId,
      startsAt: input.when.start,
      endsAt: input.when.end,
      timeZone: input.when.timeZone,
      organizerRef: mine ? `${mine.provider}:${mine.id}` : null,
      organizerName: mine ? mine.name : null,
      createdAt: new Date(),
    });
    await audit(db, { actor, action: "calendar_invite_sent", candidateId: input.candidate.id, jobId: input.candidate.jobId, detail: input.provider });
    return { ok: true };
  } catch (error) {
    if (event) await adapter.cancel(event).catch((e) => logError("calendar.orphan", e));
    const message = failureMessage(error, "The calendar invitation could not be sent.", "calendar.schedule");
    await audit(db, { actor, action: "calendar_invite_failed", candidateId: input.candidate.id, jobId: input.candidate.jobId, detail: `${input.provider}: ${message}` }).catch((e) => logError("calendar.audit", e));
    return { ok: false, error: `${CALENDAR_LABELS[input.provider]}: ${message} The link below still works; send it yourself.` };
  }
}

/** Active (not cancelled) invitations of a candidate. */
export function activeEvents(db: Db, candidateId: string) {
  return db.select().from(calendarEvents).where(and(eq(calendarEvents.candidateId, candidateId), isNull(calendarEvents.cancelledAt)));
}

/** Puts a newly issued link into the candidate's existing invitations. Returns an error message per failure. */
export async function updateInvitations(db: Db, candidate: InviteCandidate, text: InviteText, actor = "recruiter"): Promise<string[]> {
  const errors: string[] = [];
  for (const ev of await activeEvents(db, candidate.id)) {
    try {
      await CALENDARS[ev.provider].update(scheduledEvent(ev), {
        ...text,
        start: ev.startsAt,
        end: ev.endsAt,
        timeZone: ev.timeZone,
        candidate: { name: candidate.name, email: candidate.email },
        organizerEmail: organizerEmail(),
        idempotencyKey: inviteKey(candidate.id, ev.startsAt),
      });
      await audit(db, { actor, action: "calendar_invite_updated", candidateId: candidate.id, jobId: candidate.jobId, detail: ev.provider });
    } catch (error) {
      errors.push(`${CALENDAR_LABELS[ev.provider]}: ${failureMessage(error, "the invitation could not be updated.", "calendar.update")}`);
    }
  }
  return errors;
}

/**
 * Cancels a candidate's invitations. A provider failure leaves the row active, so maintenance retries it.
 * Audits under the candidate's pseudonym unless `realId`; `quiet` skips the failure audit.
 * Returns how many could not be cancelled. Never throws.
 */
export async function cancelInvitations(db: Db, candidateId: string, actor: string, opts: { quiet?: boolean; realId?: boolean } = {}): Promise<number> {
  let failed = 0;
  const [owner] = opts.realId ? [] : await db.select({ applicationId: candidates.applicationId }).from(candidates).where(eq(candidates.id, candidateId));
  const auditId = opts.realId ? candidateId : candidatePseudonym(candidateId, owner?.applicationId);
  for (const ev of await activeEvents(db, candidateId)) {
    try {
      await CALENDARS[ev.provider].cancel(scheduledEvent(ev));
      await db.update(calendarEvents).set({ cancelledAt: new Date() }).where(eq(calendarEvents.id, ev.id));
      await audit(db, { actor, action: "calendar_invite_cancelled", candidateId: auditId }).catch((e) => logError("calendar.audit", e));
    } catch (error) {
      failed++;
      logError("calendar.cancel", error);
      if (!opts.quiet) await audit(db, { actor, action: "calendar_invite_failed", candidateId: auditId }).catch((e) => logError("calendar.audit", e));
    }
  }
  return failed;
}

/**
 * Retries failed cancellations of invitations whose candidate was erased, whose stage was cancelled,
 * or whose application was rejected or closed. Returns how many candidates it tried.
 */
export async function retryCancellations(db: Db, limit = 10): Promise<number> {
  const due = await db
    .selectDistinct({ candidateId: calendarEvents.candidateId, erased: isNotNull(candidates.deletedAt) })
    .from(calendarEvents)
    .innerJoin(candidates, eq(candidates.id, calendarEvents.candidateId))
    .leftJoin(applications, eq(applications.id, candidates.applicationId))
    .where(and(isNull(calendarEvents.cancelledAt), or(isNotNull(candidates.deletedAt), isNotNull(candidates.cancelledAt), inArray(applications.status, ["rejected", "closed"]))))
    .limit(limit);
  for (const d of due) await cancelInvitations(db, d.candidateId, "system", { quiet: true, realId: !d.erased });
  return due.length;
}
