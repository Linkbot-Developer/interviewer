// The recruiter's agenda: scheduled interviews across every job, for the in-app agenda and the private calendar feed.
import { and, asc, eq, gte, isNull, lte, ne, or } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import type { InterviewEvent } from "@/lib/ics";
import { interviewEnd, interviewStart } from "@/lib/interview-event";
import { DAY_MS, HOUR_MS } from "@/lib/time-units";

export type AgendaRow = {
  candidateId: string;
  candidateName: string;
  jobId: string;
  jobTitle: string;
  start: Date;
  end: Date;
  source: "fixed" | "picked" | "meeting" | "stage";
};

/** Interviews that have not ended (an hour of grace) and start within `days`, soonest first. Erased, cancelled and finished ones are left out. */
export async function scheduledInterviews(db: Db, o: { now?: Date; days?: number } = {}): Promise<AgendaRow[]> {
  const now = (o.now ?? new Date()).getTime();
  const from = new Date(now - 3 * HOUR_MS);
  const to = new Date(now + (o.days ?? 60) * DAY_MS);
  const inRange = (c: typeof candidates.scheduledAt) => and(gte(c, from), lte(c, to));
  const rows = await db
    .select({ c: candidates, jobTitle: jobs.title, lengthMinutes: jobs.lengthMinutes })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(and(isNull(candidates.deletedAt), isNull(candidates.cancelledAt), ne(candidates.status, "completed"), or(inRange(candidates.scheduledAt), inRange(candidates.meetingAt), inRange(candidates.openAt))))
    .orderBy(asc(candidates.createdAt))
    .limit(500);
  return rows
    .flatMap(({ c, jobTitle, lengthMinutes }): AgendaRow[] => {
      const start = interviewStart(c);
      if (!start) return [];
      const minutes = c.kind === "meeting" ? lengthMinutes : Math.round((lengthMinutes * c.timeFactor) / 100);
      const source = c.scheduledAt ? (c.timing === "pick" ? "picked" : "fixed") : c.meetingAt ? "meeting" : "stage";
      return [{ candidateId: c.id, candidateName: c.name, jobId: c.jobId, jobTitle, start, end: interviewEnd(start, minutes), source }];
    })
    .filter((r) => r.end.getTime() >= now - HOUR_MS && r.start.getTime() <= to.getTime())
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
