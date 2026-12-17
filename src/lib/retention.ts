import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { scrubDeleted, type Db } from "./db";
import { loadCandidate } from "./db/load";
import { logError, logInfo } from "./log";
import { aiViews, applications, auditLog, candidates, integrityEvents, ratings, reports, turns, type Candidate } from "./db/schema";
import { applicationTombstone, candidateTombstone } from "./retention-columns";
import { audit, candidatePseudonym, pseudonymiseAudit } from "./audit";
import { loadRetentionDays } from "./settings";
import { cancelInvitations } from "./meetings/calendar";
import { sweepErasedOrphans } from "./erasure-sweep";
import { flushDeletions, recordingErasureStatements, recordingPathsFor } from "./recording/erase";
import { DAY_MS } from "./time-units";

type Application = typeof applications.$inferSelect;

/** Batch statements that delete every row and recording file tied to these candidates. */
async function relatedRowDeletions(db: Db, ids: string[]) {
  const recordingFiles = await recordingPathsFor(db, ids);
  return [
    db.delete(turns).where(inArray(turns.candidateId, ids)),
    ...recordingErasureStatements(db, ids, recordingFiles),
    db.delete(integrityEvents).where(inArray(integrityEvents.candidateId, ids)),
    db.delete(reports).where(inArray(reports.candidateId, ids)),
    db.delete(ratings).where(inArray(ratings.candidateId, ids)),
    db.delete(aiViews).where(inArray(aiViews.candidateId, ids)),
  ] as const;
}

async function finishErasure(db: Db, scrub: boolean) {
  await sweepErasedOrphans(db).catch((error) => logError("retention.sweep", error));
  if (scrub) await scrubDeleted(db).catch((error) => logError("retention.scrub", error));
}

/**
 * Erases a candidate's personal data, leaving a tombstone row and a pseudonymised audit trail. A session of an application
 * erases the whole application, unless `stageOnly`, which erases that one session and cancels the invited stages after it.
 */
export async function deleteCandidateData(db: Db, candidateId: string, actor: string, reason: string, scrub = true, opts: { stageOnly?: boolean } = {}) {
  const row = await loadCandidate(db, candidateId);
  if (!row || row.deletedAt) return false;
  if (row.applicationId && !opts.stageOnly) return eraseApplication(db, row.applicationId, actor, reason, scrub);
  const stageOnlyAppId = row.applicationId;
  const laterIds = stageOnlyAppId
    ? (await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.applicationId, stageOnlyAppId), gt(candidates.stageIndex, row.stageIndex), isNull(candidates.cancelledAt), isNull(candidates.deletedAt), eq(candidates.status, "invited")))).map((r) => r.id)
    : [];
  const pseudonym = candidatePseudonym(candidateId, row.applicationId);
  await db.batch([
    ...(await relatedRowDeletions(db, [candidateId])),
    db.update(candidates).set(stageOnlyAppId ? { ...candidateTombstone(), cancelledAt: new Date(), consentWithdrawnAt: new Date() } : candidateTombstone()).where(eq(candidates.id, candidateId)),
    ...(stageOnlyAppId
      ? [
          db.run(sql`UPDATE candidates SET cancelled_at = ${Date.now()}, session_hash = NULL, token_expires_at = MIN(token_expires_at, ${Date.now()}) WHERE application_id = ${stageOnlyAppId} AND stage_index > ${row.stageIndex} AND cancelled_at IS NULL AND deleted_at IS NULL AND status = 'invited'`),
        ]
      : []),
    pseudonymiseAudit(db, candidateId, row.applicationId),
    db.insert(auditLog).values({ actor, action: "candidate_data_deleted", candidateId: pseudonym, jobId: row.jobId, detail: reason, createdAt: new Date() }),
  ]);
  if (stageOnlyAppId) await recomputeRetention(db, stageOnlyAppId).catch((error) => logError("retention.recompute", error));
  logInfo("retention.erased", "candidate data erased", { pseudonym });
  await flushDeletions(db).catch((error) => logError("retention.recording", error));
  await cancelInvitations(db, candidateId, actor).catch((error) => logError("retention.calendar", error));
  for (const id of laterIds) await cancelInvitations(db, id, actor, { realId: true }).catch((error) => logError("retention.calendar", error));
  await pseudonymiseAudit(db, candidateId, row.applicationId).catch((error) => logError("retention.audit", error));
  await finishErasure(db, scrub);
  return true;
}

/** Erases every session of an application and the application row in one batch, leaving tombstones and a pseudonymised audit trail. */
export async function eraseApplication(db: Db, applicationId: string, actor: string, reason: string, scrub = true): Promise<boolean> {
  const [app] = await db.select().from(applications).where(eq(applications.id, applicationId));
  if (!app) return false;
  const sessions = await db.select({ id: candidates.id, jobId: candidates.jobId, deletedAt: candidates.deletedAt }).from(candidates).where(eq(candidates.applicationId, applicationId)).orderBy(asc(candidates.stageIndex), asc(candidates.createdAt));
  if (app.deletedAt && sessions.every((s) => s.deletedAt)) return false;
  const ids = sessions.map((s) => s.id);
  const anchor = sessions[0]!;
  const pseudonym = candidatePseudonym(anchor.id, applicationId);
  await db.batch([
    ...(await relatedRowDeletions(db, ids)),
    db.update(candidates).set(candidateTombstone({ perRow: true })).where(and(eq(candidates.applicationId, applicationId), isNull(candidates.deletedAt))),
    ...(app.deletedAt ? [] : [db.update(applications).set(applicationTombstone()).where(eq(applications.id, applicationId))]),
    ...ids.map((id) => pseudonymiseAudit(db, id, applicationId)),
    db.insert(auditLog).values({ actor, action: "candidate_data_deleted", candidateId: pseudonym, jobId: anchor.jobId, detail: reason, createdAt: new Date() }),
  ]);
  logInfo("retention.erased", "application data erased", { pseudonym });
  await flushDeletions(db).catch((error) => logError("retention.recording", error));
  for (const id of ids) {
    await cancelInvitations(db, id, actor).catch((error) => logError("retention.calendar", error));
    await pseudonymiseAudit(db, id, applicationId).catch((error) => logError("retention.audit", error));
  }
  await finishErasure(db, scrub);
  return true;
}

export const stagesMaxRetentionDays = (retentionDays: number) => Math.min(6 * retentionDays, 180);

const isMultiStage = (app: Application, sessions: Candidate[]) => (app.stages?.length ?? 1) > 1 || new Set(sessions.map((s) => s.stageIndex)).size > 1;

const retentionCapAt = (app: Application, retentionDays: number) => app.createdAt.getTime() + stagesMaxRetentionDays(retentionDays) * DAY_MS;

const allSessionsDue = (sessions: Candidate[], nowMs: number) => sessions.every((s) => s.purgeAfter && s.purgeAfter.getTime() <= nowMs);

/** The latest event of an application. Pending windows and links count only while it is active and the stage is not cancelled or completed. */
function lastEventAt(app: Application, sessions: Candidate[]): number {
  const ended = app.status !== "active";
  let last = app.createdAt.getTime();
  for (const s of sessions) {
    const marks = [s.completedAt, s.decisionAt, s.missedAt, s.cancelledAt, s.createdAt];
    if (!ended && !s.cancelledAt && s.status !== "completed") marks.push(s.closeAt, s.tokenExpiresAt);
    for (const m of marks) if (m && m.getTime() > last) last = m.getTime();
  }
  if (ended && app.closedAt && app.closedAt.getTime() > last) last = app.closedAt.getTime();
  return last;
}

/** Whether a multi-stage application may be purged now: nothing still waits for its candidate and its own date has passed, or the cap has. */
function multiStageDue(app: Application, sessions: Candidate[], nowMs: number, retentionDays: number): boolean {
  const beforeCap = nowMs < retentionCapAt(app, retentionDays);
  const waiting = app.status === "active" && sessions.some((s) => !s.cancelledAt && s.status === "invited" && !s.decision && !(s.closeAt && s.closeAt.getTime() <= nowMs));
  if (waiting && beforeCap) return false;
  if (!app.purgeAfter) return allSessionsDue(sessions, nowMs);
  return app.purgeAfter.getTime() <= nowMs || !beforeCap;
}

/**
 * Writes one `purge_after` to a multi-stage application and its live sessions: the latest event plus the retention days,
 * capped at created_at plus stagesMaxRetentionDays. Returns the date in ms, or null when nothing was written.
 */
export async function recomputeRetention(db: Db, applicationId: string, _now = new Date(), opts: { onlyLower?: boolean } = {}): Promise<number | null> {
  const [app] = await db.select().from(applications).where(eq(applications.id, applicationId));
  if (!app || app.deletedAt) return null;
  const rows = await db.select().from(candidates).where(and(eq(candidates.applicationId, applicationId), isNull(candidates.deletedAt)));
  if (!isMultiStage(app, rows)) return null;
  const days = await loadRetentionDays(db);
  const due = Math.min(lastEventAt(app, rows) + days * DAY_MS, retentionCapAt(app, days));
  if (opts.onlyLower && app.purgeAfter && app.purgeAfter.getTime() <= due) return null;
  const purgeAfter = new Date(due);
  await db.batch([
    db.update(applications).set({ purgeAfter }).where(eq(applications.id, applicationId)),
    db.update(candidates).set({ purgeAfter }).where(and(eq(candidates.applicationId, applicationId), isNull(candidates.deletedAt))),
  ]);
  return due;
}

/**
 * Erases every application and loose session whose retention date has passed. An application is erased as one, never
 * while a session is started. Returns the number of applications and loose sessions erased.
 */
export async function purgeExpired(db: Db, actor = "system", now = new Date()): Promise<number> {
  const nowMs = now.getTime();
  const due = await db
    .select({ id: candidates.id, applicationId: candidates.applicationId })
    .from(candidates)
    .where(and(isNull(candidates.deletedAt), or(and(isNotNull(candidates.purgeAfter), lte(candidates.purgeAfter, now)), sql`EXISTS (SELECT 1 FROM applications a WHERE a.id = ${candidates.applicationId} AND a.purge_after <= ${nowMs})`), ne(candidates.status, "started")));
  let erased = 0;
  let retentionDays: number | undefined;
  const seen = new Set<string>();
  for (const c of due) {
    if (!c.applicationId) {
      if (await deleteCandidateData(db, c.id, actor, "retention period elapsed", false)) erased++;
      continue;
    }
    if (seen.has(c.applicationId)) continue;
    seen.add(c.applicationId);
    const [app] = await db.select().from(applications).where(eq(applications.id, c.applicationId));
    const sessions = await db.select().from(candidates).where(and(eq(candidates.applicationId, c.applicationId), isNull(candidates.deletedAt)));
    if (!app || sessions.length === 0) continue;
    if (sessions.some((s) => s.status === "started" && !s.cancelledAt)) continue;
    const ready = isMultiStage(app, sessions) ? multiStageDue(app, sessions, nowMs, (retentionDays ??= await loadRetentionDays(db))) : allSessionsDue(sessions, nowMs);
    if (!ready) continue;
    if (await eraseApplication(db, c.applicationId, actor, "retention period elapsed", false)) erased++;
  }
  if (erased > 0) {
    await scrubDeleted(db).catch((error) => logError("retention.scrub", error));
    await audit(db, { actor, action: "retention_purge", detail: `${erased} candidate(s)` });
  }
  return erased;
}
