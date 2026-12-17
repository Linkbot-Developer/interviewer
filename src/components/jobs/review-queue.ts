// Server-only queries for the dashboard's "To review" and "Interrupted" lists and the candidate page's "Next to review".

import { and, asc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import type { MeetingProvider } from "@/lib/meetings/transcript-types";

export type QueueItem = {
  candidateId: string;
  name: string;
  email: string;
  jobId: string;
  jobTitle: string;
  kind: "ai" | "meeting";
  provider: MeetingProvider | null;
  mode: "voice" | "text" | null;
  /** When the interview finished (ms). For an interview waiting on its transcript: when the candidate agreed. */
  completedAt: number;
  /** "ready", "failed", or "pending" while the scorecard is being prepared. */
  reportState: string;
  stage?: { n: number; title: string } | null;
};

export type Interrupted = { jobId: string; title: string; count: number };

const queueColumns = {
  candidateId: candidates.id,
  name: candidates.name,
  email: candidates.email,
  jobId: candidates.jobId,
  jobTitle: jobs.title,
  kind: candidates.kind,
  provider: candidates.meetingProvider,
  mode: candidates.mode,
  completedAt: candidates.completedAt,
  consentAt: candidates.consentAt,
  reportStatus: candidates.reportStatus,
};

const notInterrupted = or(isNull(candidates.endedReason), ne(candidates.endedReason, "connection_lost"));

/** Completed interviews with no decision yet, across jobs, oldest first. Interrupted ones are left out. */
export async function getReviewQueue(): Promise<QueueItem[]> {
  const db = await getDb();
  const rows = await db
    .select(queueColumns)
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(and(eq(candidates.status, "completed"), isNull(candidates.decision), isNull(candidates.deletedAt), notInterrupted))
    .orderBy(asc(candidates.completedAt), asc(candidates.id));
  return rows.map(({ consentAt, reportStatus, ...r }) => ({
    ...r,
    completedAt: (r.completedAt ?? consentAt ?? new Date(0)).getTime(),
    reportState: reportStatus === "ready" || reportStatus === "failed" ? reportStatus : "pending",
  }));
}

/** Interviews cut off by a lost connection with no decision yet, counted per job. */
export async function getInterrupted(): Promise<Interrupted[]> {
  const db = await getDb();
  const rows = await db
    .select({ jobId: candidates.jobId, title: jobs.title, count: sql<number>`count(*)` })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(and(eq(candidates.status, "completed"), isNull(candidates.decision), isNull(candidates.deletedAt), eq(candidates.endedReason, "connection_lost")))
    .groupBy(candidates.jobId, jobs.title)
    .orderBy(asc(jobs.title));
  return rows.map((r) => ({ jobId: r.jobId, title: r.title, count: Number(r.count) }));
}

/**
 * The interview to open after this one: the next one in the queue (oldest first), or the oldest remaining
 * when this was the last or is no longer in the queue. `left` counts the others still waiting.
 */
export async function nextToReview(afterCandidateId: string): Promise<{ nextId: string | null; left: number }> {
  const queue = await getReviewQueue();
  const at = queue.findIndex((q) => q.candidateId === afterCandidateId);
  const rest = queue.filter((q) => q.candidateId !== afterCandidateId);
  const nextId = at >= 0 && at < queue.length - 1 ? queue[at + 1]!.candidateId : (rest[0]?.candidateId ?? null);
  return { nextId, left: rest.length };
}
