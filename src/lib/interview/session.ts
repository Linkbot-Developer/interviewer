import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { cookies } from "next/headers";
import { after } from "next/server";
import type { Db } from "@/lib/db";
import { getDb } from "@/lib/db";
import { candidates, integrityEvents, jobs, settings, turns, type Candidate, type Job } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { DROP_GAP_MS, MAX_PAUSED_MS, MAX_SESSION_MS, RESUME_WINDOW_MS } from "@/lib/env";
import { logError } from "@/lib/log";
import { CANDIDATE_COOKIE, candidateFromSession } from "@/lib/invite";
import { generateAndStoreReport } from "@/lib/report/generate";
import { loadSessionJob } from "@/lib/stages/guide";
import { isMultiStage } from "@/lib/stages/links";
import { recomputeRetention } from "@/lib/retention";

/** Milliseconds of interview time, excluding periods when the connection was down. */
export const activeMs = (c: Pick<Candidate, "startedAt" | "pausedMs">, now = Date.now()) =>
  c.startedAt ? Math.max(0, now - c.startedAt.getTime() - c.pausedMs) : 0;

export type EndReason = "completed" | "candidate_ended" | "connection_lost" | "time_limit";

/** Marks the interview complete, sets the retention deadline and queues the report. */
export async function finalize(db: Db, candidate: Candidate, reason: EndReason, now = new Date()): Promise<Candidate> {
  if (candidate.status === "completed") return candidate;
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const retentionDays = cfg?.retentionDays ?? 30;
  // A session of a multi-stage application has no date of its own: the application's one date is recomputed (capped) below.
  const multi = await isMultiStage(db, candidate);
  const [updated] = await db
    .update(candidates)
    .set({
      status: "completed",
      completedAt: now,
      endedReason: reason,
      ...(multi ? {} : { purgeAfter: new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000) }),
      turnStartedAt: null,
      reportStatus: "pending",
      reportError: null,
      reportAttempts: 0,
      reportRequestedAt: new Date(),
    })
    // Not on an erased interview: erasure keeps the status, and this would write a date and a report request onto the tombstone.
    .where(and(eq(candidates.id, candidate.id), eq(candidates.status, "started"), isNull(candidates.deletedAt)))
    .returning();
  if (!updated) return candidate;
  if (multi && updated.applicationId) await recomputeRetention(db, updated.applicationId, now).catch((error) => logError("retention.recompute", error));
  await audit(db, {
    actor: reason === "connection_lost" || reason === "time_limit" ? "system" : "candidate",
    action: "interview_completed",
    candidateId: candidate.id,
    jobId: candidate.jobId,
    detail: reason,
  });
  // Every stage's session gets its own report, on the same database. generateAndStoreReport records its own failures; the maintenance job retries them.
  const run = () => generateAndStoreReport(candidate.id, "system", db).catch((error) => logError("report.queue", error));
  try {
    after(run); // after the response has been sent
  } catch {
    void run(); // outside a request scope (tests, scripts)
  }
  return updated;
}

/**
 * Records that the candidate's browser is alive. A gap longer than the resume
 * window ends the interview; a shorter drop pauses the clock for its duration,
 * up to a total allowance. An interview that runs far past its planned length
 * is closed, so a session can never be kept open indefinitely.
 */
export async function touch(db: Db, candidate: Candidate, lengthMinutes: number, now = new Date()): Promise<Candidate> {
  if (candidate.status !== "started" || !candidate.lastSeenAt) return candidate;
  const gap = now.getTime() - candidate.lastSeenAt.getTime();
  if (gap > RESUME_WINDOW_MS) {
    await db.insert(integrityEvents).values({
      candidateId: candidate.id,
      type: "connection_lost",
      tMs: activeMs(candidate, candidate.lastSeenAt.getTime()),
      detail: "Connection was lost for more than 2 minutes; the interview was closed.",
      createdAt: now,
    });
    // The interview really ended when the candidate was last seen, so retention counts from then.
    return finalize(db, candidate, "connection_lost", candidate.lastSeenAt);
  }
  const overLength = activeMs(candidate, now.getTime()) > lengthMinutes * 60_000 * 1.5 + 5 * 60_000;
  const overSession = candidate.startedAt ? now.getTime() - candidate.startedAt.getTime() > MAX_SESSION_MS : false;
  if (overLength || overSession) return finalize(db, candidate, "time_limit", now);

  const dropped = gap > DROP_GAP_MS;
  const credit = dropped ? Math.max(0, Math.min(gap, MAX_PAUSED_MS - candidate.pausedMs)) : 0;
  // Conditional on the last-seen value we read, so two concurrent requests cannot both credit the same gap.
  const [updated] = await db
    .update(candidates)
    .set({ lastSeenAt: now, pausedMs: candidate.pausedMs + credit })
    .where(and(eq(candidates.id, candidate.id), eq(candidates.lastSeenAt, candidate.lastSeenAt)))
    .returning();
  if (!updated) {
    const [current] = await db.select().from(candidates).where(eq(candidates.id, candidate.id));
    return current ?? candidate;
  }
  if (dropped) {
    await db.insert(integrityEvents).values({
      candidateId: candidate.id,
      type: "connection_lost",
      tMs: activeMs(candidate, candidate.lastSeenAt.getTime()),
      detail: `Reconnected after ${Math.round(gap / 1000)} s; the interview resumed.`,
      createdAt: now,
    });
  }
  return updated;
}

/** The candidate's full time allowance in minutes: the job's planned length, stretched by any extra time. */
export const allowedMinutes = (job: { lengthMinutes: number }, candidate: { timeFactor: number }) => (job.lengthMinutes * candidate.timeFactor) / 100;

/** Closes interviews whose candidate vanished or that ran past their limit. */
export async function sweepStale(db: Db, now = new Date()): Promise<number> {
  const open = await db.select().from(candidates).where(eq(candidates.status, "started"));
  if (open.length === 0) return 0;
  const jobRows = await db.select().from(jobs).where(inArray(jobs.id, [...new Set(open.map((c) => c.jobId))]));
  const byId = new Map(jobRows.map((j) => [j.id, j]));
  let closed = 0;
  for (const c of open) {
    // A stage session has its own length; every other session keeps the job's.
    const row = byId.get(c.jobId);
    const length = row ? (await loadSessionJob(db, row, c)).lengthMinutes : 45;
    const after = await touchIfStale(db, c, allowedMinutes({ lengthMinutes: length }, c), now);
    if (after.status === "completed") closed += 1;
  }
  return closed;
}

/** Like touch(), but leaves a live interview's last-seen time alone. */
async function touchIfStale(db: Db, c: Candidate, lengthMinutes: number, now: Date): Promise<Candidate> {
  if (!c.lastSeenAt) return c;
  const stale = now.getTime() - c.lastSeenAt.getTime() > RESUME_WINDOW_MS;
  const overSession = c.startedAt ? now.getTime() - c.startedAt.getTime() > MAX_SESSION_MS : false;
  return stale || overSession ? touch(db, c, lengthMinutes, now) : c;
}

export type CandidateSession = { db: Db; candidate: Candidate; job: Job };

/** Resolves the candidate from the session cookie and refreshes liveness. */
export async function getCandidateSession(): Promise<CandidateSession | null> {
  const db = await getDb();
  // strict: every interview route that writes goes through here, and a cancelled stage or an ended application stops them.
  const found = await candidateFromSession(db, (await cookies()).get(CANDIDATE_COOKIE)?.value, { strict: true });
  if (!found) return null;
  const [jobRow] = await db.select().from(jobs).where(eq(jobs.id, found.jobId));
  if (!jobRow) return null;
  // The job as this session sees it: a stage session gets its own rounds and length, every other session gets the job unchanged.
  const job = await loadSessionJob(db, jobRow, found);
  const candidate = await touch(db, found, allowedMinutes(job, found));
  return { db, candidate, job };
}

export const loadTurns = (db: Db, candidateId: string) =>
  db.select().from(turns).where(eq(turns.candidateId, candidateId)).orderBy(asc(turns.seq));
