import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Db } from "./db";
import { aiViews, applications, auditLog, candidates, integrityEvents, ratings, reports, turns } from "./db/schema";
import { candidatePseudonym } from "./audit";
import { candidateTombstone } from "./retention-columns";
import { sweepErasedRecordings } from "./recording/erase";

/** Audit actions that name an adjustment; erasure turns them into one neutral code (same list as retention.ts). */
const ADJUSTMENT_ACTIONS = ["adjustment_requested", "typed_answers_allowed", "typed_answers_disallowed"];

const erasedIds = (db: Db) => db.select({ id: candidates.id }).from(candidates).where(isNotNull(candidates.deletedAt));

/**
 * Appsec A2/B7. Erasure deletes in one batch, but a writer that was already running (a turn waiting on the model, a
 * scorecard being generated, a rating being saved) can still add a row after it. Nothing else would ever purge such a
 * row: purgeExpired skips tombstones. This removes whatever is attached to a candidate whose `deleted_at` is set, and
 * folds its audit rows under the pseudonym again. It covers every in-flight writer, including ones added later.
 * Idempotent and cheap: a no-op returns 0. Returns the number of rows removed or rewritten.
 */
export async function sweepErasedOrphans(db: Db): Promise<number> {
  let changed = 0;
  // A session created after an application's erasure batch (an Advance racing it) is tombstoned here, before its data is swept.
  const erasedApps = db.select({ id: applications.id }).from(applications).where(isNotNull(applications.deletedAt));
  const late = await db.update(candidates).set(candidateTombstone({ perRow: true })).where(and(isNull(candidates.deletedAt), inArray(candidates.applicationId, erasedApps)));
  changed += late.rowsAffected;
  // An erased application keeps no plan, no dates and no key (an older build, or a repair, may have left one).
  const scrubbed = await db
    .update(applications)
    .set({ stages: null, closedAt: null, purgeAfter: null, idempotencyKey: null })
    .where(and(isNotNull(applications.deletedAt), or(isNotNull(applications.stages), isNotNull(applications.closedAt), isNotNull(applications.purgeAfter), isNotNull(applications.idempotencyKey))));
  changed += scrubbed.rowsAffected;
  const ids = erasedIds(db);
  const removed = await db.batch([
    db.delete(turns).where(inArray(turns.candidateId, ids)),
    db.delete(integrityEvents).where(inArray(integrityEvents.candidateId, ids)),
    db.delete(reports).where(inArray(reports.candidateId, ids)),
    // The ratings ledger and AI-view marks are append-only (no UPDATE); erasure is their only exit.
    db.delete(ratings).where(inArray(ratings.candidateId, ids)),
    db.delete(aiViews).where(inArray(aiViews.candidateId, ids)),
    // A finished turn can leave a state blob or a retention deadline on the tombstone.
    db
      .update(candidates)
      .set({ state: null, purgeAfter: null })
      .where(and(isNotNull(candidates.deletedAt), or(isNotNull(candidates.state), isNotNull(candidates.purgeAfter)))),
  ]);
  for (const result of removed) changed += result.rowsAffected;
  // A recording piece registered or processed after the erasure batch: its row goes and its files are queued for deletion.
  changed += await sweepErasedRecordings(db);

  // Audit rows written under the plain id after the erasure (calendar withdrawals, a failed scorecard, ...).
  const plain = await db
    .selectDistinct({ id: auditLog.candidateId, applicationId: candidates.applicationId })
    .from(auditLog)
    .innerJoin(candidates, eq(candidates.id, auditLog.candidateId))
    .where(isNotNull(candidates.deletedAt));
  for (const { id, applicationId } of plain) {
    if (!id) continue;
    const result = await db
      .update(auditLog)
      .set({
        // One person, one pseudonym: the application's, when the session belongs to one.
        candidateId: candidatePseudonym(id, applicationId),
        detail: null,
        action: sql`CASE WHEN ${inArray(auditLog.action, ADJUSTMENT_ACTIONS)} THEN 'candidate_request' ELSE ${auditLog.action} END`,
      })
      .where(eq(auditLog.candidateId, id));
    changed += result.rowsAffected;
  }
  return changed;
}
