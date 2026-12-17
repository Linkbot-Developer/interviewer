import { and, eq, isNull, lt, or } from "drizzle-orm";
import { pruneSessions } from "./auth";
import type { Db } from "./db";
import { candidates } from "./db/schema";
import { sweepErasedOrphans } from "./erasure-sweep";
import { sweepStale } from "./interview/session";
import { logError, logInfo } from "./log";
import { pruneRateLimits } from "./rate-limit";
import { generateAndStoreReport } from "./report/generate";
import { purgeExpired } from "./retention";
import { writeSnapshots } from "./review/agreement-report";

const MAX_REPORT_ATTEMPTS = 4;
const RETRY_AFTER_MS = 3 * 60 * 1000;

/** Re-runs reports that failed, or that were queued when a server process died. */
export async function retryReports(db: Db, now = new Date()): Promise<number> {
  const stuckBefore = new Date(now.getTime() - RETRY_AFTER_MS);
  const due = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.status, "completed"),
        isNull(candidates.deletedAt),
        lt(candidates.reportAttempts, MAX_REPORT_ATTEMPTS),
        or(
          and(eq(candidates.reportStatus, "failed"), lt(candidates.reportRequestedAt, stuckBefore)),
          and(eq(candidates.reportStatus, "pending"), lt(candidates.reportRequestedAt, stuckBefore)),
        ),
      ),
    )
    .limit(10);
  for (const c of due) await generateAndStoreReport(c.id, "system", db);
  return due.length;
}

export type MaintenanceScope = "candidate" | "recruiter";

export type MaintenanceStep = {
  name: string;
  /** candidate: cheap, run from candidate traffic; recruiter: slow (retention purge, model calls), run from signed-in traffic. The daily run does both. */
  scope: MaintenanceScope;
  /** Returns a count where it makes sense (closed, purged, retried, removed); 0 otherwise. */
  run: (db: Db, ctx: { now: Date; actor: string }) => Promise<number>;
};

/**
 * The one list of maintenance steps. runMaintenance (daily run, local timer) runs all of them in this order;
 * maintenance-trigger.ts runs the steps of one scope, in this order, from ordinary traffic. A step added
 * here is in both, so the two cannot drift apart.
 */
export const MAINTENANCE_STEPS: MaintenanceStep[] = [
  { name: "sweep", scope: "candidate", run: (db, { now }) => sweepStale(db, now) },
  // Before purge: erasure deletes the ratings, so a closed month's agreement aggregate is stored first.
  { name: "snapshots", scope: "recruiter", run: async (db, { now }) => (await writeSnapshots(db, now), 0) },
  { name: "purge", scope: "recruiter", run: (db, { now, actor }) => purgeExpired(db, actor, now) },
  { name: "reports", scope: "recruiter", run: (db, { now }) => retryReports(db, now) },
  // Calendar invitations of deleted candidates whose cancellation failed earlier.
  { name: "calendar", scope: "candidate", run: async (db) => (await (await import("./meetings/calendar")).retryCancellations(db)) as number },
  // Rows an erasure left behind (late writes by an interview that was still open when the candidate was deleted).
  { name: "orphans", scope: "candidate", run: (db) => sweepErasedOrphans(db) },
  // Recording pieces a request's after() did not finish, pieces that will never arrive, whole-interview MP4s not made yet,
  // and files waiting to be deleted. Processing and joining need ffmpeg: from a function without it (candidate traffic on
  // Vercel) they do nothing, and the daily cron, which ships it, does them.
  {
    name: "recording",
    scope: "candidate",
    run: async (db, { now }) => {
      const rec = await import("./recording/erase");
      await rec.markLostPieces(db, now);
      const processed = await (await import("./recording/process")).processPending(db, { now, limit: 5 });
      await (await import("./recording/whole")).saveDueWholes(db, { now });
      await rec.flushDeletions(db, { now });
      return processed;
    },
  },
  {
    name: "prune",
    scope: "candidate",
    run: async (db, { now }) => {
      await pruneRateLimits(db, now);
      await pruneSessions(db, now);
      return 0;
    },
  },
];

/**
 * Everything that must happen on a schedule whether or not anyone is signed in:
 * close abandoned interviews, store agreement snapshots of closed months, delete data past its
 * retention date, retry reports, and clear expired limiter and session rows.
 */
export async function runMaintenance(db: Db, actor = "system", now = new Date()) {
  const result = { closed: 0, purged: 0, reportsRetried: 0 };
  for (const { name, run } of MAINTENANCE_STEPS) {
    try {
      const count = await run(db, { now, actor });
      if (name === "sweep") result.closed = count;
      else if (name === "purge") result.purged = count;
      else if (name === "reports") result.reportsRetried = count;
    } catch (error) {
      logError(`maintenance.${name}`, error);
    }
  }
  if (result.closed || result.purged || result.reportsRetried) logInfo("maintenance", "run finished", result);
  return result;
}
