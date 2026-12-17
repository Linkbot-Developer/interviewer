import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { Db } from "./db";
import { aiViews, applications, auditLog, candidates, integrityEvents, ratings, reports, turns } from "./db/schema";
import { pseudonymiseAudit } from "./audit";
import { candidateTombstone } from "./retention-columns";
import { sweepErasedRecordings } from "./recording/erase";

const rowsChanged = (results: { rowsAffected: number }[]) => results.reduce((n, r) => n + r.rowsAffected, 0);

const erasedCandidateIds = (db: Db) => db.select({ id: candidates.id }).from(candidates).where(isNotNull(candidates.deletedAt));
const erasedApplicationIds = (db: Db) => db.select({ id: applications.id }).from(applications).where(isNotNull(applications.deletedAt));

async function tombstoneLateSessions(db: Db): Promise<number> {
  const result = await db
    .update(candidates)
    .set(candidateTombstone({ perRow: true }))
    .where(and(isNull(candidates.deletedAt), inArray(candidates.applicationId, erasedApplicationIds(db))));
  return result.rowsAffected;
}

async function scrubErasedApplications(db: Db): Promise<number> {
  const result = await db
    .update(applications)
    .set({ stages: null, closedAt: null, purgeAfter: null, idempotencyKey: null })
    .where(and(isNotNull(applications.deletedAt), or(isNotNull(applications.stages), isNotNull(applications.closedAt), isNotNull(applications.purgeAfter), isNotNull(applications.idempotencyKey))));
  return result.rowsAffected;
}

async function purgeErasedCandidateData(db: Db): Promise<number> {
  const ids = erasedCandidateIds(db);
  const results = await db.batch([
    db.delete(turns).where(inArray(turns.candidateId, ids)),
    db.delete(integrityEvents).where(inArray(integrityEvents.candidateId, ids)),
    db.delete(reports).where(inArray(reports.candidateId, ids)),
    db.delete(ratings).where(inArray(ratings.candidateId, ids)),
    db.delete(aiViews).where(inArray(aiViews.candidateId, ids)),
    db
      .update(candidates)
      .set({ state: null, purgeAfter: null })
      .where(and(isNotNull(candidates.deletedAt), or(isNotNull(candidates.state), isNotNull(candidates.purgeAfter)))),
  ]);
  return rowsChanged(results);
}

async function repseudonymizeAuditRows(db: Db): Promise<number> {
  const plain = await db
    .selectDistinct({ id: auditLog.candidateId, applicationId: candidates.applicationId })
    .from(auditLog)
    .innerJoin(candidates, eq(candidates.id, auditLog.candidateId))
    .where(isNotNull(candidates.deletedAt));
  const [first, ...rest] = plain.flatMap(({ id, applicationId }) => (id ? [pseudonymiseAudit(db, id, applicationId)] : []));
  if (!first) return 0;
  return rowsChanged(await db.batch([first, ...rest]));
}

/**
 * Removes or rewrites whatever writers added to erased candidates and applications after their erasure batch:
 * late sessions are tombstoned, their data deleted, recordings queued for deletion and audit rows moved under
 * the pseudonym. Idempotent. Returns the number of rows removed or rewritten.
 */
export async function sweepErasedOrphans(db: Db): Promise<number> {
  let changed = await tombstoneLateSessions(db);
  changed += await scrubErasedApplications(db);
  changed += await purgeErasedCandidateData(db);
  changed += await sweepErasedRecordings(db);
  changed += await repseudonymizeAuditRows(db);
  return changed;
}
