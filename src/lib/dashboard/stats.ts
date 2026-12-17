// The figures on the dashboard home, loaded from the database. Every figure counts interviews, one `candidates` row each,
// and leaves out erased candidates.
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates as c, jobs, type Candidate } from "@/lib/db/schema";
import { upcomingInterviews } from "@/lib/meetings/upcoming";
import { DAY_MS, HOUR_MS } from "@/lib/time-units";
import { addDays, median, periodWindow, startOfDay, dailyCounts, type PeriodDays, type Window } from "./figures";
import { between, counted, countWhere as n, expiresAt, finished, invitedAt, lapsedAt, started, toReview, unfinished, unusedLive, voided } from "./rules";

/** A link that stops working within this many days is listed as running out. */
export const EXPIRING_DAYS = 3;

export type Decision = NonNullable<Candidate["decision"]>;

/**
 * Throughput of one period: what happened in it, whenever the link went out. `lapsed` = interviews that became
 * unfinished in the period, so finished and lapsed together are the interviews that settled in it. Durations are
 * medians in ms, null when nothing was finished or decided.
 */
export type Throughput = { invited: number; finished: number; lapsed: number; decisions: number; timeToFinish: number | null; timeToDecision: number | null };

/** How far the interviews whose links went out in the period have got. `open` = neither finished nor settled yet. */
type Cohort = { invited: number; started: number; finished: number; unfinished: number; open: number; decided: number; movedForward: number };

export type Pipeline = {
  window: Window;
  current: Throughput;
  previous: Throughput;
  /** Decisions made in the current period, by kind. */
  decisionsBy: Record<Decision, number>;
  cohort: Cohort;
  /** Interviews finished per day of the current period. */
  daily: { day: number; count: number }[];
};

/** The period figures in two queries: one row of counts, and the finish and decision times of the two periods. */
export async function loadPipeline(db: Db, now: Date, days: PeriodDays): Promise<Pipeline> {
  const w = periodWindow(now, days);
  const t = now.getTime();
  const curEnd = w.end + 1;
  const inCur = (col: unknown) => between(col, w.start, curEnd);
  const inPrev = (col: unknown) => between(col, w.prevStart, w.start);
  const [counts] = await db
    .select({
      invited: n(inCur(invitedAt)),
      invitedPrev: n(inPrev(invitedAt)),
      finished: n(sql`${finished} AND ${inCur(c.completedAt)}`),
      finishedPrev: n(sql`${finished} AND ${inPrev(c.completedAt)}`),
      lapsed: n(sql`${unfinished(t)} AND ${inCur(lapsedAt)}`),
      lapsedPrev: n(sql`${unfinished(t)} AND ${inPrev(lapsedAt)}`),
      shortlist: n(sql`${c.decision} = 'shortlist' AND ${inCur(c.decisionAt)}`),
      proceed: n(sql`${c.decision} = 'proceed' AND ${inCur(c.decisionAt)}`),
      hold: n(sql`${c.decision} = 'hold' AND ${inCur(c.decisionAt)}`),
      reject: n(sql`${c.decision} = 'reject' AND ${inCur(c.decisionAt)}`),
      decisionsPrev: n(sql`${c.decision} IS NOT NULL AND ${inPrev(c.decisionAt)}`),
      cStarted: n(sql`${inCur(invitedAt)} AND ${started}`),
      cFinished: n(sql`${inCur(invitedAt)} AND ${finished}`),
      cUnfinished: n(sql`${inCur(invitedAt)} AND ${unfinished(t)}`),
      cVoided: n(sql`${inCur(invitedAt)} AND ${voided}`),
      cDecided: n(sql`${inCur(invitedAt)} AND ${c.decision} IS NOT NULL`),
      cForward: n(sql`${inCur(invitedAt)} AND ${c.decision} IN ('shortlist', 'proceed')`),
    })
    .from(c)
    .where(counted);
  const times = await db
    .select({ invitedAt: sql<number>`${invitedAt}`, completedAt: c.completedAt, decisionAt: c.decisionAt })
    .from(c)
    .where(sql`${counted} AND ${finished} AND (${c.completedAt} >= ${w.prevStart} OR ${c.decisionAt} >= ${w.prevStart})`);

  const k = counts!;
  const done = times.filter((r) => r.completedAt).map((r) => ({ invited: Number(r.invitedAt), at: r.completedAt!.getTime(), decided: r.decisionAt?.getTime() ?? null }));
  const finishedIn = (from: number, to: number) => done.filter((r) => r.at >= from && r.at < to);
  const decidedIn = (from: number, to: number) => done.filter((r) => r.decided !== null && r.decided >= from && r.decided < to);
  const through = (from: number, to: number, base: Omit<Throughput, "timeToFinish" | "timeToDecision">): Throughput => ({
    ...base,
    timeToFinish: median(finishedIn(from, to).map((r) => r.at - r.invited)),
    timeToDecision: median(decidedIn(from, to).map((r) => r.decided! - r.at)),
  });
  const decisionsBy = { shortlist: Number(k.shortlist), proceed: Number(k.proceed), hold: Number(k.hold), reject: Number(k.reject) };
  const cohortInvited = Number(k.invited);
  const cohortFinished = Number(k.cFinished);
  const cohortUnfinished = Number(k.cUnfinished);
  return {
    window: w,
    current: through(w.start, curEnd, { invited: cohortInvited, finished: Number(k.finished), lapsed: Number(k.lapsed), decisions: Object.values(decisionsBy).reduce((a, b) => a + b, 0) }),
    previous: through(w.prevStart, w.start, { invited: Number(k.invitedPrev), finished: Number(k.finishedPrev), lapsed: Number(k.lapsedPrev), decisions: Number(k.decisionsPrev) }),
    decisionsBy,
    cohort: {
      invited: cohortInvited,
      started: Number(k.cStarted),
      finished: cohortFinished,
      unfinished: cohortUnfinished,
      open: cohortInvited - cohortFinished - cohortUnfinished - Number(k.cVoided),
      decided: Number(k.cDecided),
      movedForward: Number(k.cForward),
    },
    daily: dailyCounts(finishedIn(w.start, curEnd).map((r) => r.at), w),
  };
}

/** One job's pipeline since it was created, and what waits on it now. Times are ms. */
export type JobHealth = {
  id: string;
  title: string;
  seniority: string;
  lengthMinutes: number;
  published: boolean;
  archived: boolean;
  invited: number;
  started: number;
  finished: number;
  unfinished: number;
  toReview: number;
  /** When the interview that has waited longest for review was finished. */
  oldestWaitingAt: number | null;
  /** The latest invite, start, finish or decision. Null when nobody was invited. */
  lastActivityAt: number | null;
};

/** Every job, newest first, with its counts from one grouped query. */
export async function loadJobHealth(db: Db, now: Date): Promise<JobHealth[]> {
  const t = now.getTime();
  const [all, rows] = await Promise.all([
    db.select({ id: jobs.id, title: jobs.title, seniority: jobs.seniority, lengthMinutes: jobs.lengthMinutes, status: jobs.status, archivedAt: jobs.archivedAt, createdAt: jobs.createdAt }).from(jobs).orderBy(desc(jobs.createdAt), asc(jobs.id)),
    db
      .select({
        jobId: c.jobId,
        invited: sql<number>`count(*)`,
        started: n(started),
        finished: n(finished),
        unfinished: n(unfinished(t)),
        toReview: n(toReview),
        oldestWaitingAt: sql<number | null>`min(case when ${toReview} then ${c.completedAt} end)`,
        lastActivityAt: sql<number | null>`max(max(${invitedAt}, coalesce(${c.startedAt}, 0), coalesce(${c.completedAt}, 0), coalesce(${c.decisionAt}, 0)))`,
      })
      .from(c)
      .where(counted)
      .groupBy(c.jobId),
  ]);
  const byJob = new Map(rows.map((r) => [r.jobId, r]));
  return all.map((j) => {
    const r = byJob.get(j.id);
    return {
      id: j.id,
      title: j.title,
      seniority: j.seniority,
      lengthMinutes: j.lengthMinutes,
      published: j.status === "published",
      archived: j.archivedAt != null,
      invited: Number(r?.invited ?? 0),
      started: Number(r?.started ?? 0),
      finished: Number(r?.finished ?? 0),
      unfinished: Number(r?.unfinished ?? 0),
      toReview: Number(r?.toReview ?? 0),
      oldestWaitingAt: r?.oldestWaitingAt == null ? null : Number(r.oldestWaitingAt),
      lastActivityAt: r?.lastActivityAt == null ? null : Number(r.lastActivityAt),
    };
  });
}

type ScheduledItem = { candidateId: string; name: string; jobId: string; jobTitle: string; startsAt: number };
type ExpiringItem = { candidateId: string; name: string; jobId: string; jobTitle: string; expiresAt: number };
export type ComingUp = {
  /**
   * Interviews with a time in the next 7 days, soonest first, at most `limit`: calendar invitations, and meetings with a
   * planned time. A meeting with a calendar invitation is listed once, at the invitation's time.
   */
  scheduled: ScheduledItem[];
  scheduledTotal: number;
  /** How many of them start today. */
  today: number;
  /** Unused links that stop working within EXPIRING_DAYS, soonest first, at most `limit`. */
  expiring: ExpiringItem[];
  expiringTotal: number;
};

/** Each candidate once, at their first listed item, soonest first. */
function firstPerCandidate(items: ScheduledItem[]): ScheduledItem[] {
  const byCandidate = new Map<string, ScheduledItem>();
  for (const s of items) if (!byCandidate.has(s.candidateId)) byCandidate.set(s.candidateId, s);
  return [...byCandidate.values()].sort((a, b) => a.startsAt - b.startsAt);
}

export async function loadComingUp(db: Db, now: Date, limit = 5): Promise<ComingUp> {
  const t = now.getTime();
  const tomorrow = addDays(startOfDay(t), 1);
  const [events, meetings, expiring] = await Promise.all([
    upcomingInterviews(db, { now, days: 7, limit: 50 }),
    db
      .select({ candidateId: c.id, name: c.name, jobId: c.jobId, jobTitle: jobs.title, at: c.meetingAt })
      .from(c)
      .innerJoin(jobs, eq(jobs.id, c.jobId))
      .where(and(counted, sql`${c.kind} = 'meeting' AND NOT ${finished} AND NOT ${voided} AND ${c.consentDeclinedAt} IS NULL`, between(c.meetingAt, t - HOUR_MS, t + 7 * DAY_MS)))
      .orderBy(asc(c.meetingAt))
      .limit(50),
    db
      .select({ candidateId: c.id, name: c.name, jobId: c.jobId, jobTitle: jobs.title, expiresAt: sql<number>`${expiresAt}`, total: sql<number>`count(*) over ()` })
      .from(c)
      .innerJoin(jobs, eq(jobs.id, c.jobId))
      .where(and(counted, unusedLive(t), sql`${expiresAt} <= ${t + EXPIRING_DAYS * DAY_MS}`))
      .orderBy(sql`${expiresAt}`, asc(c.id))
      .limit(limit),
  ]);
  const all = firstPerCandidate([
    ...events.map((e) => ({ candidateId: e.candidateId, name: e.candidateName, jobId: e.jobId, jobTitle: e.jobTitle, startsAt: e.startsAt.getTime() })),
    ...meetings.map((m) => ({ candidateId: m.candidateId, name: m.name, jobId: m.jobId, jobTitle: m.jobTitle, startsAt: m.at!.getTime() })),
  ]);
  return {
    scheduled: all.slice(0, limit),
    scheduledTotal: all.length,
    today: all.filter((s) => s.startsAt < tomorrow).length,
    expiring: expiring.map((r) => ({ candidateId: r.candidateId, name: r.name, jobId: r.jobId, jobTitle: r.jobTitle, expiresAt: Number(r.expiresAt) })),
    expiringTotal: Number(expiring[0]?.total ?? 0),
  };
}
