import { and, asc, gte, isNull, lte } from "drizzle-orm";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { calendarEvents, candidates, jobs } from "@/lib/db/schema";
import { logError } from "@/lib/log";
import { CALENDARS } from "./calendar";
import type { CalendarProvider, EventStatus, Rsvp } from "./types";

export type UpcomingRow = {
  id: string;
  provider: CalendarProvider;
  eventId: string;
  calendarId: string;
  startsAt: Date;
  endsAt: Date;
  timeZone: string;
  organizerRef: string | null;
  organizerName: string | null;
  candidateId: string;
  candidateName: string;
  jobId: string;
  jobTitle: string;
};

/** Scheduled interviews that have not ended (an hour of grace), soonest first. Erased and cancelled sessions are left out. */
export async function upcomingInterviews(db: Db, o: { now?: Date; days?: number; limit?: number } = {}): Promise<UpcomingRow[]> {
  const now = (o.now ?? new Date()).getTime();
  return db
    .select({
      id: calendarEvents.id,
      provider: calendarEvents.provider,
      eventId: calendarEvents.eventId,
      calendarId: calendarEvents.calendarId,
      startsAt: calendarEvents.startsAt,
      endsAt: calendarEvents.endsAt,
      timeZone: calendarEvents.timeZone,
      organizerRef: calendarEvents.organizerRef,
      organizerName: calendarEvents.organizerName,
      candidateId: candidates.id,
      candidateName: candidates.name,
      jobId: jobs.id,
      jobTitle: jobs.title,
    })
    .from(calendarEvents)
    .innerJoin(candidates, eq(candidates.id, calendarEvents.candidateId))
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(
      and(
        isNull(calendarEvents.cancelledAt),
        isNull(candidates.deletedAt),
        isNull(candidates.cancelledAt),
        gte(calendarEvents.endsAt, new Date(now - 3600_000)),
        lte(calendarEvents.startsAt, new Date(now + (o.days ?? 60) * 24 * 3600_000)),
      ),
    )
    .orderBy(asc(calendarEvents.startsAt))
    .limit(o.limit ?? 50);
}

/** What the calendar says now, set against what we stored. */
export type Live =
  | { state: "ok"; recruiter: Rsvp | null; candidate: Rsvp | null }
  | { state: "moved"; start: Date; end: Date; recruiter: Rsvp | null; candidate: Rsvp | null }
  | { state: "gone" }
  | { state: "unknown" };

/** A move of a minute or more counts; seconds of rounding do not. */
const MOVED_MS = 60_000;

export function compare(row: Pick<UpcomingRow, "startsAt" | "endsAt">, status: EventStatus): Live {
  if (status.gone) return { state: "gone" };
  const { recruiter, candidate } = status;
  if (status.start && Math.abs(status.start.getTime() - row.startsAt.getTime()) >= MOVED_MS) {
    return { state: "moved", start: status.start, end: status.end ?? new Date(status.start.getTime() + (row.endsAt.getTime() - row.startsAt.getTime())), recruiter, candidate };
  }
  return { state: "ok", recruiter, candidate };
}

/**
 * Asks each calendar how its event looks now, in parallel and capped. One failing call leaves that row "unknown";
 * it never breaks the page and never throws.
 */
export async function inspectUpcoming(rows: UpcomingRow[], cap = 20): Promise<Map<string, Live>> {
  const out = new Map<string, Live>();
  await Promise.all(
    rows.map(async (row, i) => {
      const adapter = CALENDARS[row.provider];
      if (i >= cap || !adapter.inspect) return void out.set(row.id, { state: "unknown" });
      try {
        out.set(row.id, compare(row, await adapter.inspect({ provider: row.provider, eventId: row.eventId, calendarId: row.calendarId })));
      } catch (e) {
        logError("calendar.inspect", e);
        out.set(row.id, { state: "unknown" });
      }
    }),
  );
  return out;
}
