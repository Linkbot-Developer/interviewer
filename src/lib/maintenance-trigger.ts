import { eq } from "drizzle-orm";
import { after } from "next/server";
import { getDb, type Db } from "./db";
import { rateLimits } from "./db/schema";
import { logError, logInfo } from "./log";
import { withinLimit } from "./rate-limit";

// Serverless hosting has no long-running timer, so the daily cron was the only trigger. These run the
// same maintenance from ordinary traffic, after the response, at most once per window across all
// instances. The lease is a row in rate_limits taken with one atomic upsert (withinLimit), so ten
// simultaneous callers give one run. The daily cron and the local timer (runMaintenance) stay as the floor.
//
// Two sides, two leases:
//  - candidate: cheap steps, from candidate traffic (heartbeat, end) and health checks. Abandoned
//    interviews close, calendar cancellations retry, expired limiter and session rows go.
//  - recruiter: the slow steps (agreement snapshots, retention purge), from signed-in recruiter traffic via
//    requireRecruiter(). Never on candidate requests, so an interview is not slowed. No step calls the model.

export const MAINTENANCE_WINDOW_MS = 5 * 60 * 1000;
export const CANDIDATE_BUDGET_MS = 20_000;
export const RECRUITER_BUDGET_MS = 120_000;

export type { MaintenanceScope } from "./maintenance";
type MaintenanceScope = import("./maintenance").MaintenanceScope;

// The steps are the shared list in maintenance.ts (the daily run uses the same one). It is imported when a
// run starts, not at load: auth.ts calls triggerMaintenance, and maintenance.ts imports auth.
async function stepsFor(scope: MaintenanceScope) {
  return (await import("./maintenance")).MAINTENANCE_STEPS.filter((s) => s.scope === scope);
}

class BudgetExceeded extends Error {}

/** Takes the lease for this window. A held lease is seen with a read, so the common case writes nothing. */
async function acquire(db: Db, scope: MaintenanceScope, now: Date): Promise<boolean> {
  const key = `maintenance:lease:${scope}`;
  const [held] = await db.select({ resetAt: rateLimits.resetAt }).from(rateLimits).where(eq(rateLimits.key, key));
  if (held && held.resetAt.getTime() > now.getTime()) return false;
  return withinLimit(db, key, 1, MAINTENANCE_WINDOW_MS, now.getTime());
}

/**
 * Runs the maintenance steps of one side if no run started within the window. Resolves true when this
 * call took the lease, false otherwise. Never rejects: a failing step is logged and the next one still
 * runs; when the time budget is spent the remaining steps wait for the next window.
 */
export async function maybeRunMaintenance(db: Db, scope: MaintenanceScope, opts: { now?: Date; budgetMs?: number } = {}): Promise<boolean> {
  try {
    const now = opts.now ?? new Date();
    if (!(await acquire(db, scope, now))) return false;
    const budgetMs = opts.budgetMs ?? (scope === "candidate" ? CANDIDATE_BUDGET_MS : RECRUITER_BUDGET_MS);
    const started = Date.now();
    const deadline = started + budgetMs;
    for (const { name, run } of await stepsFor(scope)) {
      const left = deadline - Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (left <= 0) throw new BudgetExceeded();
        await Promise.race([run(db, { now, actor: "system" }), new Promise<never>((_, reject) => void (timer = setTimeout(() => reject(new BudgetExceeded()), left)))]);
      } catch (error) {
        if (error instanceof BudgetExceeded) {
          logError("maintenance.budget", new Error(`budget of ${budgetMs} ms spent before step ${name} finished`), { side: scope });
          break;
        }
        logError(`maintenance.${name}`, error, { side: scope });
      } finally {
        clearTimeout(timer);
      }
    }
    logInfo("maintenance", "triggered run finished", { scope, ms: Date.now() - started });
    return true;
  } catch (error) {
    logError("maintenance.trigger", error, { side: scope });
    return false;
  }
}

/**
 * Schedules a run after the response is sent. Never delays or fails the response: outside a request
 * (scripts, tests) after() is unavailable and this does nothing.
 */
export function triggerMaintenance(scope: MaintenanceScope): void {
  try {
    after(async () => {
      try {
        await maybeRunMaintenance(await getDb(), scope);
      } catch (error) {
        logError("maintenance.trigger", error, { side: scope });
      }
    });
  } catch (error) {
    // after() throws when it is called outside a request scope (scripts, tests) and when the framework
    // cannot schedule it. The second case means maintenance silently never runs, so it is logged, at most
    // once a minute per process so that a script calling this in a loop does not flood the log.
    const now = Date.now();
    if (now - lastAfterFailureLog >= AFTER_FAILURE_LOG_EVERY_MS) {
      lastAfterFailureLog = now;
      logError("maintenance.after", error, { side: scope });
    }
  }
}

const AFTER_FAILURE_LOG_EVERY_MS = 60_000;
let lastAfterFailureLog = -Infinity;
