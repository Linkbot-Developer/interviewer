import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, calendarEvents, candidates, type Candidate } from "@/lib/db/schema";
import { audit, candidatePseudonym } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { logError } from "@/lib/log";
import { googleCalendar } from "./google";
import { larkCalendar } from "./lark";
import { microsoftCalendar } from "./microsoft";
import { CalendarError, type CalendarAdapter, type CalendarProvider, type ScheduleInput } from "./types";

export const CALENDARS: Record<CalendarProvider, CalendarAdapter> = { lark: larkCalendar, google: googleCalendar, microsoft: microsoftCalendar };
export const CALENDAR_LABELS: Record<CalendarProvider, string> = { lark: "Lark Calendar", google: "Google Calendar", microsoft: "Outlook / Microsoft 365" };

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

/** Invitation text. The link is the only way in; the AI notice and consent are on the page it opens. */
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

type When = { start: Date; end: Date; timeZone: string };

/**
 * Sends a calendar invitation for a new link. Never throws: a calendar failure
 * must not lose the link, which the recruiter still sees and can send by hand.
 */
export async function sendInvitation(
  db: Db,
  input: {
    provider: CalendarProvider;
    candidate: Pick<Candidate, "id" | "name" | "email" | "jobId">;
    text: { title: string; description: string; joinUrl: string; joinLabel?: string };
    when: When;
    actor?: string;
    /** The person who signed in to the calendar system on this device. Without one, the configured organizer owns the event. */
    organizer?: { provider: CalendarProvider; id: string; name: string };
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  // The person who sent it. The default is only for a caller that has not been updated to pass one.
  const actor = input.actor ?? "recruiter";
  const adapter = CALENDARS[input.provider];
  const mine = input.organizer && input.organizer.provider === input.provider ? input.organizer : undefined;
  const scheduleInput: ScheduleInput = {
    ...input.text,
    ...input.when,
    candidate: { name: input.candidate.name, email: input.candidate.email },
    organizerEmail: organizerEmail(),
    organizerId: mine ? mine.id : undefined,
    idempotencyKey: `iv-${input.candidate.id}-${input.when.start.getTime()}`,
  };
  let event: Awaited<ReturnType<CalendarAdapter["schedule"]>> | null = null;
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
    // The event exists but could not be recorded: withdraw it, or it could never be cancelled later.
    if (event) await adapter.cancel(event).catch((e) => logError("calendar.orphan", e));
    const message = error instanceof CalendarError ? error.message : "The calendar invitation could not be sent.";
    if (!(error instanceof CalendarError)) logError("calendar.schedule", error);
    await audit(db, { actor, action: "calendar_invite_failed", candidateId: input.candidate.id, jobId: input.candidate.jobId, detail: `${input.provider}: ${message}` }).catch((e) => logError("calendar.audit", e));
    return { ok: false, error: `${CALENDAR_LABELS[input.provider]}: ${message} The link below still works; send it yourself.` };
  }
}

/** Active (not cancelled) invitations of a candidate. */
export function activeEvents(db: Db, candidateId: string) {
  return db.select().from(calendarEvents).where(and(eq(calendarEvents.candidateId, candidateId), isNull(calendarEvents.cancelledAt)));
}

/** A new link was issued: put it into the candidate's existing invitations. Returns an error message per failure. */
export async function updateInvitations(db: Db, candidate: Pick<Candidate, "id" | "name" | "email" | "jobId">, text: { title: string; description: string; joinUrl: string; joinLabel?: string }, actor = "recruiter"): Promise<string[]> {
  const errors: string[] = [];
  for (const ev of await activeEvents(db, candidate.id)) {
    try {
      await CALENDARS[ev.provider].update(
        { provider: ev.provider, eventId: ev.eventId, calendarId: ev.calendarId },
        { ...text, start: ev.startsAt, end: ev.endsAt, timeZone: ev.timeZone, candidate: { name: candidate.name, email: candidate.email }, organizerEmail: organizerEmail(), idempotencyKey: `iv-${candidate.id}-${ev.startsAt.getTime()}` },
      );
      await audit(db, { actor, action: "calendar_invite_updated", candidateId: candidate.id, jobId: candidate.jobId, detail: ev.provider });
    } catch (error) {
      if (!(error instanceof CalendarError)) logError("calendar.update", error);
      errors.push(`${CALENDAR_LABELS[ev.provider]}: ${error instanceof CalendarError ? error.message : "the invitation could not be updated."}`);
    }
  }
  return errors;
}

/**
 * Cancels a candidate's invitations (deletion, retention purge). A provider
 * failure leaves the row active, so the maintenance job retries it: the event
 * carries the candidate's name and email until it is gone. Returns how many
 * could not be cancelled this time. Never throws.
 */
export async function cancelInvitations(db: Db, candidateId: string, actor: string, opts: { quiet?: boolean; realId?: boolean } = {}): Promise<number> {
  let failed = 0;
  // An erased candidate's audit rows were rewritten under a pseudonym with no detail: new rows must not bring the plain id
  // back, and look the same (the default). A cancelled or rejected stage is not erased: its callers pass `realId` so the
  // withdrawal is audited under the real session id and actor (design-v2 D6).
  const [owner] = opts.realId ? [] : await db.select({ applicationId: candidates.applicationId }).from(candidates).where(eq(candidates.id, candidateId));
  const auditId = opts.realId ? candidateId : candidatePseudonym(candidateId, owner?.applicationId);
  for (const ev of await activeEvents(db, candidateId)) {
    try {
      await CALENDARS[ev.provider].cancel({ provider: ev.provider, eventId: ev.eventId, calendarId: ev.calendarId });
      await db.update(calendarEvents).set({ cancelledAt: new Date() }).where(eq(calendarEvents.id, ev.id));
      await audit(db, { actor, action: "calendar_invite_cancelled", candidateId: auditId }).catch((e) => logError("calendar.audit", e));
    } catch (error) {
      failed++;
      logError("calendar.cancel", error);
      // Retries run every maintenance pass; record the first failure only, not every retry.
      if (!opts.quiet) await audit(db, { actor, action: "calendar_invite_failed", candidateId: auditId }).catch((e) => logError("calendar.audit", e));
    }
  }
  return failed;
}

/**
 * Maintenance: retries cancellations that failed. An invitation is due for withdrawal when it is not cancelled and its
 * candidate was erased, or its stage was cancelled, or its application was rejected or closed.
 */
export async function retryCancellations(db: Db, limit = 10): Promise<number> {
  const due = await db
    .selectDistinct({ candidateId: calendarEvents.candidateId, erased: isNotNull(candidates.deletedAt) })
    .from(calendarEvents)
    .innerJoin(candidates, eq(candidates.id, calendarEvents.candidateId))
    .leftJoin(applications, eq(applications.id, candidates.applicationId))
    .where(and(isNull(calendarEvents.cancelledAt), or(isNotNull(candidates.deletedAt), isNotNull(candidates.cancelledAt), inArray(applications.status, ["rejected", "closed"]))))
    .limit(limit);
  // An erased candidate's retries stay under the pseudonym; a cancelled or rejected stage's are audited under its own id.
  for (const d of due) await cancelInvitations(db, d.candidateId, "system", { quiet: true, realId: !d.erased });
  return due.length;
}
