import { lt, sql } from "drizzle-orm";
import type { Db } from "./db";
import { rateLimits } from "./db/schema";
import { clientIp } from "./http";

export const TOO_MANY_ATTEMPTS = "Too many attempts. Wait a few minutes and try again.";

/** Counts one hit against `key` in a fixed window and reports whether the count is still within `limit`. */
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

/** Counts one failed link attempt from the client address under `<prefix>:ip:`. Null while within the 10-minute limit, else the 429 response. */
export async function failedAttemptLimit(db: Db, headers: Headers, prefix: string, limits: { direct: number; perIp: number }): Promise<Response | null> {
  const ip = clientIp(headers);
  if (await withinLimit(db, `${prefix}:ip:${ip}`, ip === "direct" ? limits.direct : limits.perIp, 10 * 60 * 1000)) return null;
  return Response.json({ error: TOO_MANY_ATTEMPTS }, { status: 429 });
}

export async function pruneRateLimits(db: Db, now = new Date()) {
  await db.delete(rateLimits).where(lt(rateLimits.resetAt, now));
}
