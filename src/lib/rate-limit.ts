import { lt, sql } from "drizzle-orm";
import type { Db } from "./db";
import { rateLimits } from "./db/schema";

/**
 * Counts one hit against `key` in a fixed window and reports whether it is
 * within `limit`. The counter lives in the database, so it holds across
 * server processes and restarts. The upsert is a single atomic statement.
 */
export async function withinLimit(db: Db, key: string, limit: number, windowMs: number, now = Date.now()): Promise<boolean> {
  const resetAt = now + windowMs;
  const [row] = await db
    .insert(rateLimits)
    .values({ key, count: 1, resetAt: new Date(resetAt) })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${rateLimits.resetAt} <= ${now} then 1 else ${rateLimits.count} + 1 end`,
        resetAt: sql`case when ${rateLimits.resetAt} <= ${now} then ${resetAt} else ${rateLimits.resetAt} end`,
      },
    })
    .returning({ count: rateLimits.count });
  return (row?.count ?? limit + 1) <= limit;
}

export async function pruneRateLimits(db: Db, now = new Date()) {
  await db.delete(rateLimits).where(lt(rateLimits.resetAt, now));
}
