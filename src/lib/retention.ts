import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { scrubDeleted, type Db } from "./db";
import { logError, logInfo } from "./log";
import { aiViews, applications, auditLog, candidates, integrityEvents, ratings, reports, settings, turns } from "./db/schema";
import { applicationTombstone, candidateTombstone } from "./retention-columns";
import { audit, candidatePseudonym } from "./audit";
import { cancelInvitations } from "./meetings/calendar";
import { sweepErasedOrphans } from "./erasure-sweep";
import { flushDeletions, recordingErasureStatements, recordingPathsFor } from "./recording/erase";

/** The values the tombstone row is overwritten with: defaults for cleared columns, fixed values for replaced ones. */
const tombstone = candidateTombstone;

/** Audit actions that name an adjustment. Erasure turns them all into one neutral code. */
const ADJUSTMENT_ACTIONS = ["adjustment_requested", "typed_answers_allowed", "typed_answers_disallowed"];

/** Rewrites a candidate's audit rows: pseudonym for the id, no free text, no adjustment-revealing action. Idempotent. */
const pseudonymiseAudit = (db: Db, candidateId: string, applicationId?: string | null) =>
  db
    .update(auditLog)
    .set({
      // One person, one pseudonym: every session of an application shares the application's.
      candidateId: candidatePseudonym(candidateId, applicationId),
      detail: null,
      action: sql`CASE WHEN ${inArray(auditLog.action, ADJUSTMENT_ACTIONS)} THEN 'candidate_request' ELSE ${auditLog.action} END`,
    })
    .where(eq(auditLog.candidateId, candidateId));

/**
 * Removes everything personal about a candidate: transcript, scores, flags,
 * notes, name, email and adjustments (see CANDIDATE_COLUMNS). A
 * tombstone row stays so the job's candidate count remains coherent, and the
 * audit trail stays under a pseudonym.
 */
export async function deleteCandidateData(db: Db, candidateId: string, actor: string, reason: string, scrub = true, opts: { stageOnly?: boolean } = {}) {
  const [row] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!row || row.deletedAt) return false;
  // A session belongs to an application: erasing a person erases all of it (design-v2 D6). Only a meeting stage's
  // transcript decline erases the one stage (stageOnly), and then cancels the stages after it.
  if (row.applicationId && !opts.stageOnly) return eraseApplication(db, row.applicationId, actor, reason, scrub);
  // The stages the stage-scoped erasure cancels (their calendar invitations are withdrawn after the batch).
  const laterIds = opts.stageOnly && row.applicationId
    ? (await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.applicationId, row.applicationId), gt(candidates.stageIndex, row.stageIndex), isNull(candidates.cancelledAt), isNull(candidates.deletedAt), eq(candidates.status, "invited")))).map((r) => r.id)
    : [];
  // All or nothing: a half-deleted candidate would leave personal data behind a tombstone.
  // A batch runs as one atomic unit without holding a transaction open across
  // awaits, which would block every other writer in this process.
  const recordingFiles = await recordingPathsFor(db, [candidateId]);
  await db.batch([
    db.delete(turns).where(eq(turns.candidateId, candidateId)),
    // The recording's files are queued for deletion and its rows deleted in this batch; the files go right after it.
    ...recordingErasureStatements(db, [candidateId], recordingFiles),
    db.delete(integrityEvents).where(eq(integrityEvents.candidateId, candidateId)),
    db.delete(reports).where(eq(reports.candidateId, candidateId)),
    // The ratings ledger and its AI-view marks are append-only; erasure is their only exit (RELATED_TABLES).
    db.delete(ratings).where(eq(ratings.candidateId, candidateId)),
    db.delete(aiViews).where(eq(aiViews.candidateId, candidateId)),
    // A stage-only erasure also marks the row cancelled (the stage is over) so a later Advance may create a fresh row at its index.
    db.update(candidates).set(opts.stageOnly && row.applicationId ? { ...tombstone(), cancelledAt: new Date(), consentWithdrawnAt: new Date() } : tombstone()).where(eq(candidates.id, candidateId)),
    ...(opts.stageOnly && row.applicationId
      ? [
          // The stages after it are cancelled, links voided (they are the candidate's own and were never started).
          db.run(sql`UPDATE candidates SET cancelled_at = ${Date.now()}, session_hash = NULL, token_expires_at = MIN(token_expires_at, ${Date.now()}) WHERE application_id = ${row.applicationId} AND stage_index > ${row.stageIndex} AND cancelled_at IS NULL AND deleted_at IS NULL AND status = 'invited'`),
        ]
      : []),
    pseudonymiseAudit(db, candidateId, row.applicationId),
    // The reason is one of a few fixed strings chosen by the callers, never candidate input.
    db.insert(auditLog).values({ actor, action: "candidate_data_deleted", candidateId: candidatePseudonym(candidateId, row.applicationId), jobId: row.jobId, detail: reason, createdAt: new Date() }),
  ]);
  if (opts.stageOnly && row.applicationId) await recomputeRetention(db, row.applicationId).catch((error) => logError("retention.recompute", error));
  // What the restore procedure needs after a backup is restored: who was erased, by pseudonym, never the id or the name.
  logInfo("retention.erased", "candidate data erased", { pseudonym: candidatePseudonym(candidateId, row.applicationId) });
  await flushDeletions(db).catch((error) => logError("retention.recording", error));
  // Calendar invitations carry the candidate's name and email: withdraw them after the data is gone.
  // A provider outage leaves them for the maintenance job to retry; it never delays the deletion.
  await cancelInvitations(db, candidateId, actor).catch((error) => logError("retention.calendar", error));
  for (const id of laterIds) await cancelInvitations(db, id, actor, { realId: true }).catch((error) => logError("retention.calendar", error));
  // Cancelling writes audit rows under the plain id; fold those in too.
  await pseudonymiseAudit(db, candidateId, row.applicationId).catch((error) => logError("retention.audit", error));
  // Whatever an in-flight writer added after the batch, for this or any earlier erasure (appsec A2/B7).
  await sweepErasedOrphans(db).catch((error) => logError("retention.sweep", error));
  if (scrub) await scrubDeleted(db).catch((error) => logError("retention.scrub", error));
  return true;
}

/**
 * Erases a whole application in ONE batch: every session's transcript, ratings, scores, report and identity, and the
 * application row's own plan, dates and key. What stays is the tombstone rows, the decision record, the audit trail under
 * pseudonyms and the calendar event ids (design-v2 D6). The audit row of an application-level event carries a session id.
 */
export async function eraseApplication(db: Db, applicationId: string, actor: string, reason: string, scrub = true): Promise<boolean> {
  const [app] = await db.select().from(applications).where(eq(applications.id, applicationId));
  if (!app) return false;
  const sessions = await db.select({ id: candidates.id, jobId: candidates.jobId, deletedAt: candidates.deletedAt, stageIndex: candidates.stageIndex }).from(candidates).where(eq(candidates.applicationId, applicationId)).orderBy(asc(candidates.stageIndex), asc(candidates.createdAt));
  const live = sessions.filter((s) => !s.deletedAt);
  if (app.deletedAt && live.length === 0) return false;
  const ids = sessions.map((s) => s.id);
  const anchor = sessions[0]!;
  const recordingFiles = await recordingPathsFor(db, ids);
  await db.batch([
    db.delete(turns).where(inArray(turns.candidateId, ids)),
    // The recordings' files are queued for deletion and their rows deleted in this batch; the files go right after it.
    ...recordingErasureStatements(db, ids, recordingFiles),
    db.delete(integrityEvents).where(inArray(integrityEvents.candidateId, ids)),
    db.delete(reports).where(inArray(reports.candidateId, ids)),
    db.delete(ratings).where(inArray(ratings.candidateId, ids)),
    db.delete(aiViews).where(inArray(aiViews.candidateId, ids)),
    // By application, not by the ids read above: a session created in between (an Advance racing this erasure) is covered too.
    db.update(candidates).set(candidateTombstone({ perRow: true })).where(and(eq(candidates.applicationId, applicationId), isNull(candidates.deletedAt))),
    ...(app.deletedAt ? [] : [db.update(applications).set(applicationTombstone()).where(eq(applications.id, applicationId))]),
    ...ids.map((id) => pseudonymiseAudit(db, id, applicationId)),
    db.insert(auditLog).values({ actor, action: "candidate_data_deleted", candidateId: candidatePseudonym(anchor.id, applicationId), jobId: anchor.jobId, detail: reason, createdAt: new Date() }),
  ]);
  logInfo("retention.erased", "application data erased", { pseudonym: candidatePseudonym(anchor.id, applicationId) });
  await flushDeletions(db).catch((error) => logError("retention.recording", error));
  // Every session's calendar invitation, after the data is gone (a provider outage is retried by maintenance).
  for (const id of ids) {
    await cancelInvitations(db, id, actor).catch((error) => logError("retention.calendar", error));
    await pseudonymiseAudit(db, id, applicationId).catch((error) => logError("retention.audit", error));
  }
  await sweepErasedOrphans(db).catch((error) => logError("retention.sweep", error));
  if (scrub) await scrubDeleted(db).catch((error) => logError("retention.scrub", error));
  return true;
}

/** Cap on how long a multi-stage application can keep being extended: min(6 x retention days, 180) days from creation. */
export const stagesMaxRetentionDays = (retentionDays: number) => Math.min(6 * retentionDays, 180);

/**
 * The only writer of `purge_after` for a multi-stage application (design-v2 D6). One date for the application and every
 * live session of it: the last thing that happened (a completion, a decision, a miss or cancel, a window or link that is
 * still pending) plus the retention days, never later than created_at + the cap. A rejected or closed application stops
 * its clock at the last real event: pending links and windows of cancelled stages no longer count. Held does not extend it.
 * Single-session applications keep the dates the invite, finish and import paths write today (field diff 0).
 */
export async function recomputeRetention(db: Db, applicationId: string, _now = new Date(), opts: { onlyLower?: boolean } = {}): Promise<number | null> {
  const [app] = await db.select().from(applications).where(eq(applications.id, applicationId));
  if (!app || app.deletedAt) return null;
  const rows = await db.select().from(candidates).where(and(eq(candidates.applicationId, applicationId), isNull(candidates.deletedAt)));
  const stageCount = Math.max(app.stages?.length ?? 1, new Set(rows.map((r) => r.stageIndex)).size);
  if (stageCount <= 1) return null;
  const [cfg] = await db.select({ retentionDays: settings.retentionDays }).from(settings).where(eq(settings.id, 1));
  const days = cfg?.retentionDays ?? 30;
  const ended = app.status !== "active";
  let last = app.createdAt.getTime();
  for (const r of rows) {
    const marks = [r.completedAt, r.decisionAt, r.missedAt, r.cancelledAt, r.createdAt];
    // Pending windows and links keep an active application alive; a cancelled or ended one stops at its last real event.
    if (!ended && !r.cancelledAt && r.status !== "completed") marks.push(r.closeAt, r.tokenExpiresAt);
    for (const m of marks) if (m && m.getTime() > last) last = m.getTime();
  }
  if (ended && app.closedAt && app.closedAt.getTime() > last) last = app.closedAt.getTime();
  const due = Math.min(last + days * 86_400_000, app.createdAt.getTime() + stagesMaxRetentionDays(days) * 86_400_000);
  // Lowering the setting only ever moves a date earlier; a date already sooner is left alone.
  if (opts.onlyLower && app.purgeAfter && app.purgeAfter.getTime() <= due) return null;
  const purgeAfter = new Date(due);
  await db.batch([
    db.update(applications).set({ purgeAfter }).where(eq(applications.id, applicationId)),
    db.update(candidates).set({ purgeAfter }).where(and(eq(candidates.applicationId, applicationId), isNull(candidates.deletedAt))),
  ]);
  return due;
}

/**
 * Deletes data for every application (or loose session) whose retention deadline has passed. An application is purged as
 * one: never while any of its sessions is started or still waiting for its candidate, and never on the earliest of several
 * different dates (the latest session date decides, so a stray early date cannot erase a live application).
 * Returns the number of applications and loose sessions erased.
 */
export async function purgeExpired(db: Db, actor = "system", now = new Date()): Promise<number> {
  const due = await db
    .select({ id: candidates.id, applicationId: candidates.applicationId })
    .from(candidates)
    // An interview in progress is never purged; it gets its own deadline when it ends.
    // A session is due on its own date, or when its APPLICATION's date has passed (a session carrying a later date does not keep it).
    .where(and(isNull(candidates.deletedAt), or(and(isNotNull(candidates.purgeAfter), lte(candidates.purgeAfter, now)), sql`EXISTS (SELECT 1 FROM applications a WHERE a.id = ${candidates.applicationId} AND a.purge_after <= ${now.getTime()})`), ne(candidates.status, "started")));
  let erased = 0;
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
    const multi = (app.stages?.length ?? 1) > 1 || new Set(sessions.map((s) => s.stageIndex)).size > 1;
    // A single-session application has no clock of its own: the SESSION's purge_after alone decides, exactly as before the stages
    // work (reopen, regenerate, a late finish or import move it later than the application's date, which is set once at invite).
    if (!multi && sessions.some((s) => !s.purgeAfter || s.purgeAfter.getTime() > now.getTime())) continue;
    if (multi) {
      // A stage still waiting for its candidate keeps an ACTIVE application alive, judged by the session's state and not by
      // its link's expiry (an unlocked next stage whose link was never sent has an old token but is still open): a live,
      // undecided, unfinished session whose window has not closed. The cap bounds it, so nothing is kept for ever.
      const [cfg] = await db.select({ retentionDays: settings.retentionDays }).from(settings).where(eq(settings.id, 1));
      const capAt = app.createdAt.getTime() + stagesMaxRetentionDays(cfg?.retentionDays ?? 30) * 86_400_000;
      const pending = app.status === "active" && sessions.some((s) => !s.cancelledAt && s.status === "invited" && !s.decision && !(s.closeAt && s.closeAt.getTime() <= now.getTime()));
      if (pending && now.getTime() < capAt) continue;
      // The application's own (capped) date decides; a session carrying a later date is ignored.
      if (app.purgeAfter && app.purgeAfter.getTime() > now.getTime() && now.getTime() < capAt) continue;
      if (!app.purgeAfter && sessions.some((s) => !s.purgeAfter || s.purgeAfter.getTime() > now.getTime())) continue;
    }
    if (await eraseApplication(db, c.applicationId, actor, "retention period elapsed", false)) erased++;
  }
  if (erased > 0) await scrubDeleted(db).catch((error) => logError("retention.scrub", error));
  if (erased > 0) await audit(db, { actor, action: "retention_purge", detail: `${erased} candidate(s)` });
  return erased;
}
