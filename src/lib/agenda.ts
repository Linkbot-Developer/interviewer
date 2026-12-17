import { and, asc, eq, gte, isNull, lte, ne, or } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import type { InterviewEvent } from "@/lib/ics";

// Every scheduled interview across the agency's jobs, for the recruiter: the in-app agenda and the private calendar
// feed read the same rows. A row carries the candidate's name and the job, never their private link.

export type AgendaRow = {
  candidateId: string;
  candidateName: string;
  jobId: string;
  jobTitle: string;
  start: Date;
  end: Date;
  /** How the time was set: by the recruiter, picked by the candidate, a meeting, or a stage window. */
  source: "fixed" | "picked" | "meeting" | "stage";
};

const DAY = 24 * 3600_000;

/** Interviews that have not ended (an hour of grace) and start within `days`, soonest first. Erased, cancelled and finished ones are left out. */
export async function scheduledInterviews(db: Db, o: { now?: Date; days?: number } = {}): Promise<AgendaRow[]> {
  const now = (o.now ?? new Date()).getTime();
  const from = new Date(now - 3 * 3600_000);
  const to = new Date(now + (o.days ?? 60) * DAY);
  const inRange = (c: typeof candidates.scheduledAt) => and(gte(c, from), lte(c, to));
  const rows = await db
    .select({ c: candidates, jobTitle: jobs.title, lengthMinutes: jobs.lengthMinutes })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(and(isNull(candidates.deletedAt), isNull(candidates.cancelledAt), ne(candidates.status, "completed"), or(inRange(candidates.scheduledAt), inRange(candidates.meetingAt), inRange(candidates.openAt))))
    .orderBy(asc(candidates.createdAt))
    .limit(500);
  return rows
    .map(({ c, jobTitle, lengthMinutes }): AgendaRow | null => {
      const start = c.scheduledAt ?? c.meetingAt ?? c.openAt;
      if (!start) return null;
      const minutes = c.kind === "meeting" ? lengthMinutes : Math.round((lengthMinutes * c.timeFactor) / 100);
      const source = c.scheduledAt ? (c.timing === "pick" ? "picked" : "fixed") : c.meetingAt ? "meeting" : "stage";
      return { candidateId: c.id, candidateName: c.name, jobId: c.jobId, jobTitle, start, end: new Date(start.getTime() + (minutes + 5) * 60_000), source };
    })
    .filter((r): r is AgendaRow => r !== null && r.end.getTime() >= now - 3600_000 && r.start.getTime() <= to.getTime())
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Invites where the candidate has not picked a time yet. */
export function awaitingPick(db: Db) {
  return db
    .select({ candidateId: candidates.id, candidateName: candidates.name, jobId: jobs.id, jobTitle: jobs.title, expiresAt: candidates.tokenExpiresAt })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(and(eq(candidates.timing, "pick"), isNull(candidates.scheduledAt), isNull(candidates.deletedAt), isNull(candidates.cancelledAt), eq(candidates.status, "invited"), gte(candidates.tokenExpiresAt, new Date())))
    .orderBy(asc(candidates.tokenExpiresAt));
}

/** Feed events: candidate name and job in the title, the review page as the link. */
export function agendaEvents(rows: AgendaRow[], base: string): InterviewEvent[] {
  const host = new URL(base).hostname;
  const sequence = Math.floor(Date.now() / 1000);
  return rows.map((r) => {
    const review = `${base}/dashboard/candidates/${r.candidateId}`;
    return {
      uid: `review-${r.candidateId}@${host}`,
      sequence,
      start: r.start,
      end: r.end,
      title: `Interview: ${r.candidateName} (${r.jobTitle})`,
      description: [`Candidate: ${r.candidateName}`, `Job: ${r.jobTitle}`, `Review: ${review}`].join("\n"),
      url: review,
    };
  });
}

