import { createHmac, randomBytes } from "node:crypto";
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
  /** These three are no longer written now that typed answers are retired. Old rows keep them, so they keep a label and erasure still rewrites them. */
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
  /** What erasure turns adjustment_requested, typed_answers_allowed and typed_answers_disallowed into, so no code names an adjustment. */
  | "candidate_request"
  | "retention_purge"
  | "settings_updated"
  | "calendar_invite_sent"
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

/**
 * Key for audit pseudonyms: derived from SESSION_SECRET with a purpose label so
 * the cookie-signing use of the secret and this one never share a key.
 * Without a usable secret (the server refuses to start that way; this is for
 * scripts and tests) a random per-process key still hides the id.
 */
function pseudonymKey(): Buffer {
  if (sessionSecretOk()) return createHmac("sha256", process.env.SESSION_SECRET!.trim()).update(PSEUDONYM_PURPOSE).digest();
  processKey ??= randomBytes(32);
  return processKey;
}

/**
 * Stands in for a candidate id in audit rows once the candidate's data is
 * erased. Keyed, so the id cannot be recovered or checked against a guess
 * without the key; stable, so the rows of one erased candidate stay together.
 */
export function candidatePseudonym(candidateId: string, applicationId?: string | null): string {
  // A person in a multi-stage application is one person: every stage session, and the application's own rows, share one
  // pseudonym, keyed on the application id. Without an application id this is the candidate id's, unchanged.
  const subject = applicationId ? `application:${applicationId}` : candidateId;
  return `erased_${createHmac("sha256", pseudonymKey()).update(subject).digest("base64url").slice(0, 22)}`;
}

/** The pseudonym of a whole application. Equal to `candidatePseudonym(anySessionId, applicationId)` for every one of its sessions. */
export const applicationPseudonym = (applicationId: string): string => candidatePseudonym("", applicationId);
