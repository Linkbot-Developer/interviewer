// The dashboard's interview rules as SQL over `candidates`. Times are stored as ms.
import { sql } from "drizzle-orm";
import { candidates as c } from "@/lib/db/schema";
import { DAY_MS } from "@/lib/time-units";

/** A started interview with no sign of life for this long is counted as not finished. */
const QUIET_MS = DAY_MS;

/** When the link was handed out. */
export const invitedAt = sql`coalesce(${c.linkIssuedAt}, ${c.createdAt})`;
/** When the link stops working: the token's expiry, or the end of the stage window when that comes first. */
export const expiresAt = sql`min(${c.tokenExpiresAt}, coalesce(${c.closeAt}, ${c.tokenExpiresAt}))`;
/** An interview the dashboard counts: not erased, its link was handed out, and it was not replaced before it was done. */
export const counted = sql`(${c.deletedAt} IS NULL AND (${c.linkIssuedAt} IS NOT NULL OR ${c.applicationId} IS NULL) AND (${c.cancelledAt} IS NULL OR ${c.status} = 'completed'))`;
export const started = sql`(${c.status} <> 'invited' OR ${c.consentAt} IS NOT NULL)`;
export const finished = sql`(${c.status} = 'completed')`;
/** Never started, and the application ended: the link no longer works. */
export const voided = sql`(${c.status} = 'invited' AND ${c.applicationId} IS NOT NULL AND EXISTS (SELECT 1 FROM applications a WHERE a.id = ${c.applicationId} AND (a.status <> 'active' OR a.deleted_at IS NOT NULL)))`;
/** Not finished for good: the link ran out unused, the candidate declined, or the interview went quiet after it started. */
export const unfinished = (now: number) =>
  sql`(NOT ${voided} AND ((${c.status} = 'invited' AND (${c.consentDeclinedAt} IS NOT NULL OR (${c.consentAt} IS NULL AND ${expiresAt} <= ${now}))) OR (${c.status} = 'started' AND coalesce(${c.lastSeenAt}, ${c.startedAt}, ${invitedAt}) <= ${now - QUIET_MS})))`;
/** When an unfinished interview became unfinished: it went quiet, the candidate declined, or the link ran out. */
export const lapsedAt = sql`(CASE WHEN ${c.status} = 'started' THEN coalesce(${c.lastSeenAt}, ${c.startedAt}, ${invitedAt}) + ${QUIET_MS} WHEN ${c.consentDeclinedAt} IS NOT NULL THEN ${c.consentDeclinedAt} ELSE ${expiresAt} END)`;
/** A link nobody has used yet that still works now. */
export const unusedLive = (now: number) => sql`(${c.status} = 'invited' AND ${c.consentAt} IS NULL AND ${c.consentDeclinedAt} IS NULL AND NOT ${voided} AND ${expiresAt} > ${now})`;
/** Finished, no decision yet, and not cut off by a lost connection. */
export const toReview = sql`(${finished} AND ${c.decision} IS NULL AND (${c.endedReason} IS NULL OR ${c.endedReason} <> 'connection_lost'))`;
export const between = (col: unknown, from: number, to: number) => sql`(${col} >= ${from} AND ${col} < ${to})`;
export const countWhere = (expr: ReturnType<typeof sql>) => sql<number>`count(*) filter (where ${expr})`;
