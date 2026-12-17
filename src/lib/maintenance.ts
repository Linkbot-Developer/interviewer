import { pruneSessions } from "./auth";
import type { Db } from "./db";
import { sweepErasedOrphans } from "./erasure-sweep";
import { sweepStale } from "./interview/session";
import { logError, logInfo } from "./log";
import { pruneRateLimits } from "./rate-limit";
import { purgeExpired } from "./retention";
import { writeSnapshots } from "./review/agreement-report";

export type MaintenanceScope = "candidate" | "recruiter";

type MaintenanceStep = {
  name: string;
  /** candidate steps run from candidate traffic, recruiter steps from signed-in traffic; the daily run does both. */
  scope: MaintenanceScope;
  /** Returns a count where it makes sense (closed, purged, retried, removed); 0 otherwise. */
  run: (db: Db, ctx: { now: Date; actor: string }) => Promise<number>;
};

/** Maintenance steps in run order. runMaintenance runs all of them; maintenance-trigger.ts runs the steps of one scope. */
export const MAINTENANCE_STEPS: MaintenanceStep[] = [
  { name: "sweep", scope: "candidate", run: (db, { now }) => sweepStale(db, now) },
  { name: "snapshots", scope: "recruiter", run: async (db, { now }) => (await writeSnapshots(db, now), 0) },
  { name: "purge", scope: "recruiter", run: (db, { now, actor }) => purgeExpired(db, actor, now) },
  // Retries cancelling calendar invitations of deleted candidates.
  { name: "calendar", scope: "candidate", run: async (db) => (await import("./meetings/calendar")).retryCancellations(db) },
  // Erases rows written for a candidate after their erasure.
  { name: "orphans", scope: "candidate", run: (db) => sweepErasedOrphans(db) },
  // Marks lost recording pieces, processes pending ones, saves whole-interview MP4s and flushes pending file deletions.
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
 * Runs every maintenance step: closes abandoned interviews, stores agreement snapshots of closed months, deletes data past
 * its retention date, and clears expired limiter and session rows. Returns how many interviews closed and rows purged.
 */
export async function runMaintenance(db: Db, actor = "system", now = new Date()) {
  const result = { closed: 0, purged: 0 };
  for (const { name, run } of MAINTENANCE_STEPS) {
    try {
      const count = await run(db, { now, actor });
      if (name === "sweep") result.closed = count;
      else if (name === "purge") result.purged = count;
    } catch (error) {
      logError(`maintenance.${name}`, error);
    }
  }
  if (result.closed || result.purged) logInfo("maintenance", "run finished", result);
  return result;
}
