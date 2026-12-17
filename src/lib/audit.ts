import { createHmac, randomBytes } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import type { Db } from "./db";
import { auditLog } from "./db/schema";
import { sessionSecretOk } from "./env";

export type AuditAction =
  | "login"
  | "login_failed"
  | "logout"
  | "interview_reopened"
  | "report_failed"
  | "audit_exported"
  | "job_archived"
  | "job_restored"
  | "job_updated"
  | "job_deleted"
  | "candidate_data_exported"
  | "adjustment_requested"
  | "typed_answers_allowed"
  | "typed_answers_disallowed"
  | "job_created"
  | "guide_saved"
  | "guide_published"
  | "guide_unpublished"
  | "invite_created"
  | "interview_started"
  | "interview_completed"
  | "report_generated"
  | "candidate_viewed"
  | "comparison_viewed"
  | "reviewer_score_set"
  | "decision_set"
  | "note_saved"
  | "csv_exported"
  | "candidate_data_deleted"
  | "candidate_request"
  | "retention_purge"
  | "settings_updated"
  | "calendar_invite_sent"
  | "invite_timing_updated"
  | "interview_time_picked"
  | "calendar_feed_changed"
  | "calendar_invite_failed"
  | "calendar_account_connected"
  | "calendar_account_disconnected"
  | "calendar_invite_updated"
  | "calendar_invite_cancelled"
  | "meeting_consent_given"
  | "meeting_consent_declined"
  | "transcript_imported"
  | "transcript_import_failed"
  | "user_created"
  | "user_disabled"
  | "user_enabled"
  | "user_role_changed"
  | "user_password_reset"
  | "review_mode_changed"
  | "second_rating_saved"
  | "invite_adjusted"
  | "invite_updated"
  | "invite_withdrawn"
  | "recording_setting_changed"
  | "recording_viewed"
  | "recording_downloaded";

const ADJUSTMENT_ACTIONS: AuditAction[] = ["adjustment_requested", "typed_answers_allowed", "typed_answers_disallowed"];

/** Rewrites a candidate's audit rows: pseudonym for the id, no detail, adjustment actions folded into "candidate_request". Idempotent. */
export const pseudonymiseAudit = (db: Db, candidateId: string, applicationId?: string | null) =>
  db
    .update(auditLog)
    .set({
      candidateId: candidatePseudonym(candidateId, applicationId),
      detail: null,
      action: sql`CASE WHEN ${inArray(auditLog.action, ADJUSTMENT_ACTIONS)} THEN 'candidate_request' ELSE ${auditLog.action} END`,
    })
    .where(eq(auditLog.candidateId, candidateId));

export async function audit(
  db: Db,
  entry: { actor: string; action: AuditAction; candidateId?: string | null; jobId?: string | null; detail?: string | null },
) {
  await db.insert(auditLog).values({
    actor: entry.actor,
    action: entry.action,
    candidateId: entry.candidateId ?? null,
    jobId: entry.jobId ?? null,
    detail: entry.detail ?? null,
    createdAt: new Date(),
  });
}

const PSEUDONYM_PURPOSE = "interviewer/audit-pseudonym/v1";
let processKey: Buffer | undefined;

function pseudonymKey(): Buffer {
  if (sessionSecretOk()) return createHmac("sha256", process.env.SESSION_SECRET!.trim()).update(PSEUDONYM_PURPOSE).digest();
  processKey ??= randomBytes(32);
  return processKey;
}

/**
 * Keyed, stable stand-in for a candidate id in audit rows after erasure. Every session of one application
 * shares the application's pseudonym.
 */
export function candidatePseudonym(candidateId: string, applicationId?: string | null): string {
  const subject = applicationId ? `application:${applicationId}` : candidateId;
  return `erased_${createHmac("sha256", pseudonymKey()).update(subject).digest("base64url").slice(0, 22)}`;
}

export const applicationPseudonym = (applicationId: string): string => candidatePseudonym("", applicationId);
