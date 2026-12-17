import { and, asc, eq, gte, isNull, lte, sql } from "drizzle-orm";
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

type Window = { now?: Date; days?: number };

const upcomingWhere = (o: Window) => {
  const now = (o.now ?? new Date()).getTime();
  return and(
    isNull(calendarEvents.cancelledAt),
    isNull(candidates.deletedAt),
    isNull(candidates.cancelledAt),
    gte(calendarEvents.endsAt, new Date(now - 3600_000)),
    lte(calendarEvents.startsAt, new Date(now + (o.days ?? 60) * 24 * 3600_000)),
  );
};

/** How many interviews upcomingInterviews would list, counted up to `cap`. */
export async function countUpcoming(db: Db, o: Window & { cap: number }): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`min(count(*), ${o.cap})` })
    .from(calendarEvents)
    .innerJoin(candidates, eq(candidates.id, calendarEvents.candidateId))
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(upcomingWhere(o));
  return Number(row?.n ?? 0);
}

/** Scheduled interviews that have not ended (an hour of grace), soonest first. Erased and cancelled sessions are left out. */
export async function upcomingInterviews(db: Db, o: Window & { limit?: number } = {}): Promise<UpcomingRow[]> {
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
    .where(upcomingWhere(o))
    .orderBy(asc(calendarEvents.startsAt))
    .limit(o.limit ?? 50);
}

export type Live =
  | { state: "ok"; recruiter: Rsvp | null; candidate: Rsvp | null }
  | { state: "moved"; start: Date; end: Date; recruiter: Rsvp | null; candidate: Rsvp | null }
  | { state: "gone" }
  | { state: "unknown" };

const MOVED_MS = 60_000;

/** What the calendar says now, set against what we stored: a start a minute or more away counts as moved. */
export function compare(row: Pick<UpcomingRow, "startsAt" | "endsAt">, status: EventStatus): Live {
  if (status.gone) return { state: "gone" };
  const { recruiter, candidate } = status;
  if (status.start && Math.abs(status.start.getTime() - row.startsAt.getTime()) >= MOVED_MS) {
    return { state: "moved", start: status.start, end: status.end ?? new Date(status.start.getTime() + (row.endsAt.getTime() - row.startsAt.getTime())), recruiter, candidate };
  }
  return { state: "ok", recruiter, candidate };
}

async function liveOf(row: UpcomingRow): Promise<Live> {
  const adapter = CALENDARS[row.provider];
  if (!adapter.inspect) return { state: "unknown" };
  try {
    return compare(row, await adapter.inspect({ provider: row.provider, eventId: row.eventId, calendarId: row.calendarId }));
  } catch (e) {
    logError("calendar.inspect", e);
    return { state: "unknown" };
  }
}

/** Asks the calendars of the first `cap` rows how each event looks now, in parallel. A failing call leaves that row "unknown"; never throws. */
export async function inspectUpcoming(rows: UpcomingRow[], cap = 20): Promise<Map<string, Live>> {
  const lives = await Promise.all(rows.map((row, i): Live | Promise<Live> => (i < cap ? liveOf(row) : { state: "unknown" })));
  return new Map(rows.map((row, i) => [row.id, lives[i]!]));
}
