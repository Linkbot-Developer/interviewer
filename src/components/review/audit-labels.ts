import type { AuditAction } from "@/lib/audit";

/**
 * One sentence per stored audit action (W-31). The key is the stored code and never changes; the
 * Record type fails the build when a new AuditAction has no label. Used by the audit page and the
 * Activity panel on the candidate page.
 */
export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  login: "Signed in",
  login_failed: "Sign-in failed",
  logout: "Signed out",
  interview_reopened: "Interview reopened",
  report_failed: "Scorecard failed",
  audit_exported: "Audit log exported",
  job_archived: "Job archived",
  job_restored: "Job restored from the archive",
  job_updated: "Job details changed",
  job_deleted: "Job deleted",
  candidate_data_exported: "Candidate data exported",
  adjustment_requested: "Candidate asked to answer by typing",
  typed_answers_allowed: "Typed answers allowed",
  typed_answers_disallowed: "Typed answers not allowed",
  job_created: "Job created",
  guide_saved: "Guide saved",
  guide_published: "Guide published",
  guide_unpublished: "Guide reverted to draft",
  invite_created: "Invite created",
  interview_started: "Interview started",
  interview_completed: "Interview completed",
  report_generated: "Scorecard generated",
  candidate_viewed: "Viewed the candidate",
  comparison_viewed: "Viewed the comparison",
  reviewer_score_set: "Score set",
  decision_set: "Decision set",
  note_saved: "Note saved",
  csv_exported: "CSV exported",
  candidate_data_deleted: "Candidate data deleted",
  candidate_request: "Candidate request",
  retention_purge: "Expired data deleted",
  settings_updated: "Settings saved",
  calendar_invite_sent: "Calendar invitation sent",
  invite_timing_updated: "Interview timing changed",
  interview_time_picked: "Candidate picked a time",
  calendar_feed_changed: "Calendar feed link changed",
  calendar_invite_failed: "Calendar invitation failed",
  calendar_account_connected: "Calendar account connected",
  calendar_account_disconnected: "Calendar account disconnected",
  calendar_invite_updated: "Calendar invitation updated",
  calendar_invite_cancelled: "Calendar invitation cancelled",
  meeting_consent_given: "Candidate agreed to transcript use",
  meeting_consent_declined: "Candidate declined transcript use",
  transcript_imported: "Transcript imported",
  transcript_import_failed: "Transcript import failed",
  user_created: "User created",
  user_disabled: "User disabled",
  user_enabled: "User enabled",
  user_role_changed: "User role changed",
  user_password_reset: "User password reset",
  review_mode_changed: "Review mode changed",
  second_rating_saved: "Second rating saved",
  invite_adjusted: "Invite adjustments changed",
  invite_updated: "Invite name or email changed",
  invite_withdrawn: "Invite withdrawn",
  recording_setting_changed: "Interview recording setting changed",
  recording_viewed: "Recording watched",
  recording_downloaded: "Recording downloaded",
};

/** Filter groups on the audit page. Every action belongs to exactly one, so a new action fails the build until it is placed. */
export const AUDIT_GROUPS = {
  review: "Reviews and decisions",
  candidates: "Candidates and interviews",
  jobs: "Jobs and guides",
  people: "Sign-ins and users",
  data: "Exports and deletion",
  settings: "Settings",
} as const;
export type AuditGroup = keyof typeof AUDIT_GROUPS;

const GROUP_OF: Record<AuditAction, AuditGroup> = {
  login: "people", login_failed: "people", logout: "people", calendar_account_connected: "people", calendar_account_disconnected: "people",
  user_created: "people", user_disabled: "people", user_enabled: "people", user_role_changed: "people", user_password_reset: "people",
  interview_reopened: "candidates", interview_started: "candidates", interview_completed: "candidates", adjustment_requested: "candidates",
  typed_answers_allowed: "candidates", typed_answers_disallowed: "candidates", invite_created: "candidates", invite_adjusted: "candidates", invite_updated: "candidates", invite_withdrawn: "candidates",
  meeting_consent_given: "candidates", meeting_consent_declined: "candidates", transcript_imported: "candidates", transcript_import_failed: "candidates",
  invite_timing_updated: "candidates", interview_time_picked: "candidates", calendar_feed_changed: "people",
  calendar_invite_sent: "candidates", calendar_invite_failed: "candidates", calendar_invite_updated: "candidates", calendar_invite_cancelled: "candidates",
  candidate_viewed: "review", comparison_viewed: "review", reviewer_score_set: "review", second_rating_saved: "review", decision_set: "review", note_saved: "review",
  report_failed: "review", report_generated: "review",
  job_created: "jobs", job_archived: "jobs", job_restored: "jobs", job_updated: "jobs", job_deleted: "jobs", guide_saved: "jobs", guide_published: "jobs", guide_unpublished: "jobs",
  recording_viewed: "data", recording_downloaded: "data", recording_setting_changed: "settings",
  audit_exported: "data", candidate_data_exported: "data", csv_exported: "data", candidate_data_deleted: "data", candidate_request: "data", retention_purge: "data",
  settings_updated: "settings", review_mode_changed: "settings",
};

/** The stored action codes in one filter group. */
export const actionsInGroup = (group: AuditGroup): string[] => [
  ...(Object.keys(GROUP_OF) as AuditAction[]).filter((a) => GROUP_OF[a] === group),
  ...Object.keys(STAGE_AUDIT).filter((a) => STAGE_AUDIT[a]!.group === group),
];
export const isAuditGroup = (v: unknown): v is AuditGroup => typeof v === "string" && Object.hasOwn(AUDIT_GROUPS, v);

/**
 * Stage actions of multi-stage interviews. These codes are not in the AuditAction union yet; the server writes them
 * as plain text, so the page labels them by name here (and falls back to "Other activity" for anything else).
 * When the union gains them, move them into AUDIT_ACTION_LABELS and GROUP_OF.
 */
const STAGE_AUDIT: Record<string, { label: string; group: AuditGroup }> = {
  stage_advanced: { label: "Stage advanced", group: "review" },
  stage_held: { label: "Stage put on hold", group: "review" },
  stage_rejected: { label: "Application rejected at a stage", group: "review" },
  stage_shortlisted: { label: "Application shortlisted", group: "review" },
  stage_link_sent: { label: "Next stage link made", group: "candidates" },
  stage_rescheduled: { label: "Stage rescheduled", group: "candidates" },
  stage_cancelled: { label: "Stage cancelled", group: "candidates" },
  stage_missed: { label: "Stage window passed", group: "candidates" },
  application_erased: { label: "Application data deleted", group: "data" },
  job_stages_saved: { label: "Interview format saved", group: "jobs" },
};

const FALLBACK = "Other activity";

/** The sentence for a stored action code. An unknown code (older or newer than this build) never shows raw. */
export function auditLabel(action: string): string {
  if (Object.hasOwn(AUDIT_ACTION_LABELS, action)) return AUDIT_ACTION_LABELS[action as AuditAction];
  return Object.hasOwn(STAGE_AUDIT, action) ? STAGE_AUDIT[action]!.label : FALLBACK;
}

/** Audit rows of an erased candidate carry a keyed pseudonym that starts with "erased_". */
export const isErasedId = (id: string | null | undefined): boolean => Boolean(id && id.startsWith("erased_"));

const DECISION_WORDS: Record<string, string> = { none: "No decision", shortlist: "Shortlisted", hold: "On hold", reject: "Rejected", proceed: "Advanced" };

/**
 * The detail line of an entry. Old reviewer_score_set rows hold "competency: score", which a second
 * rater must not read, so score actions show no detail. Decision codes become the words the chips use.
 */
export function auditDetail(action: string, detail: string | null): string | null {
  if (!detail) return null;
  if (action === "reviewer_score_set" || action === "second_rating_saved") return null;
  if (action === "decision_set") {
    const parts = detail.split(" → ");
    if (parts.length === 2 && parts.every((p) => Object.hasOwn(DECISION_WORDS, p))) return parts.map((p) => DECISION_WORDS[p]).join(" → ");
  }
  return detail;
}

/** Who did it, in words. Actors are a recruiter's email or one of a few fixed codes; none shows raw. */
export function auditActor(actor: string): { text: string; source?: string } {
  if (actor === "candidate") return { text: "Candidate", source: "from the candidate's link" };
  if (actor === "system") return { text: "System" };
  if (actor === "unknown") return { text: "Unknown person" };
  if (actor === "recruiter") return { text: "A recruiter" };
  return { text: actor };
}

/** The competency id inside a score entry's detail: new rows hold the id, old rows "id: score". Never the score. */
export const competencyOf = (detail: string | null): string | null => (detail ? detail.split(":")[0]!.trim() || null : null);

export type ActivityGroup<T> = { entry: T; count: number };

/** Folds consecutive identical entries (same person, action and detail) into one with a count, newest first. */
export function groupActivity<T extends { actor: string; action: string; detail: string | null }>(entries: T[]): ActivityGroup<T>[] {
  const out: ActivityGroup<T>[] = [];
  for (const entry of entries) {
    const last = out[out.length - 1];
    if (last && last.entry.actor === entry.actor && last.entry.action === entry.action && last.entry.detail === entry.detail) last.count += 1;
    else out.push({ entry, count: 1 });
  }
  return out;
}
