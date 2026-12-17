import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, jobs, type Candidate } from "@/lib/db/schema";
import { upcomingInterviews } from "@/lib/meetings/upcoming";

// The figures on the dashboard home. Server only. Every figure counts interviews (one `candidates` row each), so a person
// invited to two stages counts twice. Nothing here reads a score, a band or a report: the home shows no AI figure, so
// no review mode or blind second rating can be broken by it. Erased candidates are left out everywhere.

export const PERIODS = [7, 30, 90] as const;
export type PeriodDays = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: PeriodDays = 30;

/** The `?period=` value, or the default for anything else. */
export function parsePeriod(raw: unknown): PeriodDays {
  const n = Number(raw);
  return PERIODS.find((p) => p === n) ?? DEFAULT_PERIOD;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A link that stops working within this many days is listed as running out. */
export const EXPIRING_DAYS = 3;
/** A started interview with no sign of life for this long is counted as not finished. */
export const QUIET_MS = DAY;

/** Local midnight of the day that holds `ms` (the server's time zone, as every date on the dashboard). */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** `ms` moved by whole calendar days, so a daylight-saving change never shifts midnight. */
export function addDays(ms: number, n: number): number {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

/** The last `days` days with today included, and the same number of days just before them. Times are ms. */
export type Window = { days: PeriodDays; start: number; end: number; prevStart: number };

export function periodWindow(now: Date, days: PeriodDays): Window {
  const start = addDays(startOfDay(now.getTime()), -(days - 1));
  return { days, start, end: now.getTime(), prevStart: addDays(start, -days) };
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Finished as a share of the links that are settled (finished or not finished). Null while none are settled. */
export function completionRate(finished: number, unfinished: number): number | null {
  return finished + unfinished === 0 ? null : finished / (finished + unfinished);
}

/** One count per day of the window, oldest first; a day with nothing is 0. Times outside the window are ignored. */
export function dailyCounts(times: number[], w: Pick<Window, "start" | "end">): { day: number; count: number }[] {
  const days: number[] = [];
  for (let d = w.start; d <= w.end; d = addDays(d, 1)) days.push(d);
  const at = new Map(days.map((d, i) => [d, i]));
  const counts = days.map(() => 0);
  for (const t of times) {
    const i = t >= w.start && t <= w.end ? at.get(startOfDay(t)) : undefined;
    if (i !== undefined) counts[i]! += 1;
  }
  return days.map((day, i) => ({ day, count: counts[i]! }));
}

// ---- The rules, in SQL, over `candidates`. Times are stored as ms. ----

const c = candidates;
/** When the link was handed out: a later stage gets its link only once the stage before it was advanced. */
const invitedAt = sql`coalesce(${c.linkIssuedAt}, ${c.createdAt})`;
/** When the link stops working: the token's expiry, or the end of the stage window when that comes first. */
const expiresAt = sql`min(${c.tokenExpiresAt}, coalesce(${c.closeAt}, ${c.tokenExpiresAt}))`;
/** An interview the dashboard counts: not erased, its link was handed out, and it was not replaced before it was done. */
const counted = sql`(${c.deletedAt} IS NULL AND (${c.linkIssuedAt} IS NOT NULL OR ${c.applicationId} IS NULL) AND (${c.cancelledAt} IS NULL OR ${c.status} = 'completed'))`;
const started = sql`(${c.status} <> 'invited' OR ${c.consentAt} IS NOT NULL)`;
const finished = sql`(${c.status} = 'completed')`;
/** Never started, and the application ended (rejected, shortlisted, closed or erased): the link no longer works. */
const voided = sql`(${c.status} = 'invited' AND ${c.applicationId} IS NOT NULL AND EXISTS (SELECT 1 FROM applications a WHERE a.id = ${c.applicationId} AND (a.status <> 'active' OR a.deleted_at IS NOT NULL)))`;
/** Not finished for good: the link ran out unused, the candidate declined, or the interview went quiet after it started. */
const unfinished = (now: number) =>
  sql`(NOT ${voided} AND ((${c.status} = 'invited' AND (${c.consentDeclinedAt} IS NOT NULL OR (${c.consentAt} IS NULL AND ${expiresAt} <= ${now}))) OR (${c.status} = 'started' AND coalesce(${c.lastSeenAt}, ${c.startedAt}, ${invitedAt}) <= ${now - QUIET_MS})))`;
/** When an unfinished interview became unfinished: it went quiet, the candidate declined, or the link ran out. */
const lapsedAt = sql`(CASE WHEN ${c.status} = 'started' THEN coalesce(${c.lastSeenAt}, ${c.startedAt}, ${invitedAt}) + ${QUIET_MS} WHEN ${c.consentDeclinedAt} IS NOT NULL THEN ${c.consentDeclinedAt} ELSE ${expiresAt} END)`;
/** A link nobody has used yet that still works now. */
const unusedLive = (now: number) => sql`(${c.status} = 'invited' AND ${c.consentAt} IS NULL AND ${c.consentDeclinedAt} IS NULL AND NOT ${voided} AND ${expiresAt} > ${now})`;
/** Finished, no decision yet, and not cut off by a lost connection: the same rule as the review queue. */
const toReview = sql`(${finished} AND ${c.decision} IS NULL AND (${c.endedReason} IS NULL OR ${c.endedReason} <> 'connection_lost'))`;
const between = (col: unknown, from: number, to: number) => sql`(${col} >= ${from} AND ${col} < ${to})`;
const n = (expr: ReturnType<typeof sql>) => sql<number>`count(*) filter (where ${expr})`;

export type Decision = NonNullable<Candidate["decision"]>;

/**
 * Throughput of one period: what happened in it, whenever the link went out. `lapsed` = interviews that became
 * unfinished in the period, so finished and lapsed together are the interviews that settled in it. Durations are
 * medians in ms, null when nothing was finished or decided.
 */
export type Throughput = { invited: number; finished: number; lapsed: number; decisions: number; timeToFinish: number | null; timeToDecision: number | null };

/** How far the interviews whose links went out in the period have got. `open` = neither finished nor settled yet. */
export type Cohort = { invited: number; started: number; finished: number; unfinished: number; open: number; decided: number; movedForward: number };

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
  const inCur = (col: unknown) => between(col, w.start, w.end + 1);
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
    current: through(w.start, w.end + 1, { invited: cohortInvited, finished: Number(k.finished), lapsed: Number(k.lapsed), decisions: Object.values(decisionsBy).reduce((a, b) => a + b, 0) }),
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
    daily: dailyCounts(finishedIn(w.start, w.end + 1).map((r) => r.at), w),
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

export type ScheduledItem = { candidateId: string; name: string; jobId: string; jobTitle: string; startsAt: number };
export type ExpiringItem = { candidateId: string; name: string; jobId: string; jobTitle: string; expiresAt: number };
export type ComingUp = {
  /** Interviews with a time in the next 7 days, soonest first, at most `limit`: calendar invitations, and meetings with a planned time. */
  scheduled: ScheduledItem[];
  scheduledTotal: number;
  /** How many of them start today. */
  today: number;
  /** Unused links that stop working within EXPIRING_DAYS, soonest first, at most `limit`. */
  expiring: ExpiringItem[];
  expiringTotal: number;
};

export async function loadComingUp(db: Db, now: Date, limit = 5): Promise<ComingUp> {
  const t = now.getTime();
  const tomorrow = addDays(startOfDay(t), 1);
  const [events, meetings, expiring] = await Promise.all([
    upcomingInterviews(db, { now, days: 7, limit: 50 }),
    db
      .select({ candidateId: c.id, name: c.name, jobId: c.jobId, jobTitle: jobs.title, at: c.meetingAt })
      .from(c)
      .innerJoin(jobs, eq(jobs.id, c.jobId))
      .where(and(counted, sql`${c.kind} = 'meeting' AND NOT ${finished} AND NOT ${voided} AND ${c.consentDeclinedAt} IS NULL`, between(c.meetingAt, t - HOUR, t + 7 * DAY)))
      .orderBy(asc(c.meetingAt))
      .limit(50),
    db
      .select({ candidateId: c.id, name: c.name, jobId: c.jobId, jobTitle: jobs.title, expiresAt: sql<number>`${expiresAt}`, total: sql<number>`count(*) over ()` })
      .from(c)
      .innerJoin(jobs, eq(jobs.id, c.jobId))
      .where(and(counted, unusedLive(t), sql`${expiresAt} <= ${t + EXPIRING_DAYS * DAY}`))
      .orderBy(sql`${expiresAt}`, asc(c.id))
      .limit(limit),
  ]);
  // A meeting with a calendar invitation is listed once, at the invitation's time.
  const scheduled = new Map<string, ScheduledItem>();
  for (const e of events) if (!scheduled.has(e.candidateId)) scheduled.set(e.candidateId, { candidateId: e.candidateId, name: e.candidateName, jobId: e.jobId, jobTitle: e.jobTitle, startsAt: e.startsAt.getTime() });
  for (const m of meetings) if (!scheduled.has(m.candidateId)) scheduled.set(m.candidateId, { candidateId: m.candidateId, name: m.name, jobId: m.jobId, jobTitle: m.jobTitle, startsAt: m.at!.getTime() });
  const all = [...scheduled.values()].sort((a, b) => a.startsAt - b.startsAt);
  return {
    scheduled: all.slice(0, limit),
    scheduledTotal: all.length,
    today: all.filter((s) => s.startsAt < tomorrow).length,
    expiring: expiring.map((r) => ({ candidateId: r.candidateId, name: r.name, jobId: r.jobId, jobTitle: r.jobTitle, expiresAt: Number(r.expiresAt) })),
    expiringTotal: Number(expiring[0]?.total ?? 0),
  };
}
