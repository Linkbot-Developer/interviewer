import { and, asc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";

// Read-only queries for the dashboard's "To review" and "Interrupted" lists, and for the candidate
// page's "Next to review". Server only (it opens the database). Lives here, not in dashboard/page.tsx,
// because a Next page may not export extra names. Nothing here reads a score or a scorecard: only the
// report's state on the candidate row.

export type QueueItem = {
  candidateId: string;
  name: string;
  email: string;
  jobId: string;
  jobTitle: string;
  kind: "ai" | "meeting";
  /** Meeting platform for a human-led interview. */
  provider: "lark" | "microsoft" | "google" | "zoom" | null;
  /** How an AI interview was taken. */
  mode: "voice" | "text" | null;
  /** When the interview finished (ms). For an interview waiting on its transcript: when the candidate agreed. */
  completedAt: number;
  /** "ready", "failed", or "pending" while the scorecard is being prepared. */
  reportState: string;
  /** Which stage this session is, when its application has stages. Number and title only, never a total. */
  stage?: { n: number; title: string } | null;
};

const row = {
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

type Row = {
  candidateId: string;
  name: string;
  email: string;
  jobId: string;
  jobTitle: string;
  kind: "ai" | "meeting";
  provider: QueueItem["provider"];
  mode: QueueItem["mode"];
  completedAt: Date | null;
  consentAt: Date | null;
  reportStatus: string;
};

const toItem = (r: Row): QueueItem => ({
  candidateId: r.candidateId,
  name: r.name,
  email: r.email,
  jobId: r.jobId,
  jobTitle: r.jobTitle,
  kind: r.kind,
  provider: r.provider,
  mode: r.mode,
  completedAt: (r.completedAt ?? r.consentAt ?? new Date(0)).getTime(),
  reportState: r.reportStatus === "ready" || r.reportStatus === "failed" ? r.reportStatus : "pending",
});

/** An interview cut off by a lost connection is listed as "Interrupted" instead: it can be reopened. */
const notInterrupted = or(isNull(candidates.endedReason), ne(candidates.endedReason, "connection_lost"));

/** Completed interviews with no decision yet, across jobs, oldest first. */
export async function getReviewQueue(): Promise<QueueItem[]> {
  const db = await getDb();
  const rows = await db
    .select(row)
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(and(eq(candidates.status, "completed"), isNull(candidates.decision), isNull(candidates.deletedAt), notInterrupted))
    .orderBy(asc(candidates.completedAt), asc(candidates.id));
  return rows.map(toItem);
}

/** Human-led candidates who agreed to transcript use and whose transcript has not been imported yet, oldest first. */
export async function getImportWaiting(): Promise<QueueItem[]> {
  const db = await getDb();
  const rows = await db
    .select(row)
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(
      and(
        eq(candidates.kind, "meeting"),
        ne(candidates.status, "completed"),
        isNotNull(candidates.consentAt),
        isNull(candidates.consentDeclinedAt),
        isNull(candidates.transcriptImportedAt),
        isNull(candidates.deletedAt),
      ),
    )
    .orderBy(asc(candidates.consentAt), asc(candidates.id));
  return rows.map(toItem);
}

/** Interviews cut off by a lost connection with no decision yet, counted per job. */
export async function getInterrupted(): Promise<{ jobId: string; title: string; count: number }[]> {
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
