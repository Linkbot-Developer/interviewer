// Runs the maintenance steps of one side (candidate or recruiter) from ordinary traffic, after the response,
// at most once per window across instances, guarded by a lease row in rate_limits.
import { eq } from "drizzle-orm";
import { after } from "next/server";
import { getDb, type Db } from "./db";
import { rateLimits } from "./db/schema";
import { logError, logInfo } from "./log";
import type { MaintenanceScope } from "./maintenance";
import { withinLimit } from "./rate-limit";

export const MAINTENANCE_WINDOW_MS = 5 * 60 * 1000;
export const CANDIDATE_BUDGET_MS = 20_000;
const RECRUITER_BUDGET_MS = 120_000;
const AFTER_FAILURE_LOG_EVERY_MS = 60_000;
let lastAfterFailureLog = -Infinity;

async function stepsFor(scope: MaintenanceScope) {
  return (await import("./maintenance")).MAINTENANCE_STEPS.filter((s) => s.scope === scope);
}

class BudgetExceeded extends Error {}

async function withinBudget(work: () => Promise<unknown>, ms: number): Promise<void> {
  if (ms <= 0) throw new BudgetExceeded();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work(), new Promise<never>((_, reject) => void (timer = setTimeout(() => reject(new BudgetExceeded()), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** Takes this window's lease. Reads first and writes only when the lease is free. */
async function acquire(db: Db, scope: MaintenanceScope, now: Date): Promise<boolean> {
  const key = `maintenance:lease:${scope}`;
  const [held] = await db.select({ resetAt: rateLimits.resetAt }).from(rateLimits).where(eq(rateLimits.key, key));
  if (held && held.resetAt.getTime() > now.getTime()) return false;
  return withinLimit(db, key, 1, MAINTENANCE_WINDOW_MS, now.getTime());
}

/**
 * Runs one side's maintenance steps if no run started within the window. Resolves true when this call took
 * the lease. Never rejects: a failing step is logged and the next one runs; once the time budget is spent the
 * remaining steps wait for the next window.
 */
export async function maybeRunMaintenance(db: Db, scope: MaintenanceScope, opts: { now?: Date; budgetMs?: number } = {}): Promise<boolean> {
  try {
    const now = opts.now ?? new Date();
    if (!(await acquire(db, scope, now))) return false;
    const budgetMs = opts.budgetMs ?? (scope === "candidate" ? CANDIDATE_BUDGET_MS : RECRUITER_BUDGET_MS);
    const started = Date.now();
    const deadline = started + budgetMs;
    for (const { name, run } of await stepsFor(scope)) {
      try {
        await withinBudget(() => run(db, { now, actor: "system" }), deadline - Date.now());
      } catch (error) {
        if (error instanceof BudgetExceeded) {
          logError("maintenance.budget", new Error(`budget of ${budgetMs} ms spent before step ${name} finished`), { side: scope });
          break;
        }
        logError(`maintenance.${name}`, error, { side: scope });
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
 * Schedules maybeRunMaintenance after the response. Never delays or fails the response. When after() cannot
 * schedule (outside a request), the failure is logged at most once a minute per process.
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
    const now = Date.now();
    if (now - lastAfterFailureLog < AFTER_FAILURE_LOG_EVERY_MS) return;
    lastAfterFailureLog = now;
    logError("maintenance.after", error, { side: scope });
  }
}
