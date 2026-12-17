import { sql } from "drizzle-orm";
import { sqliteTable, text, integer, real, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import { STAGE_MODES, type StageDef } from "@/lib/stages/types";
import type { Guide } from "@/lib/guide/schema";
import type { InterviewState } from "@/lib/interview/state";
import type { StoredReport } from "@/lib/report/schema";
import type { MeetingProvider } from "@/lib/meetings/transcript-types";

const ts = (name: string) => integer(name, { mode: "timestamp_ms" });

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  agencyName: text("agency_name").notNull().default("Linkbot"),
  logo: text("logo"), // data URL (png/jpeg/webp), size-limited on upload
  accentColor: text("accent_color").notNull().default("#2F67E0"),
  retentionDays: integer("retention_days").notNull().default(30),
  /** Email address, phone number or URL candidates use for data requests. Shown in the lobby and closing screen. */
  privacyContact: text("privacy_contact"),
  /** Meeting platforms whose transcripts may be imported for human-led interviews. Off (empty) by default. */
  transcriptProviders: text("transcript_providers", { mode: "json" }).$type<MeetingProvider[]>().notNull().default([]),
  /** Calendar used to send interview invitations, when one is configured. */
  calendarProvider: text("calendar_provider", { enum: ["lark", "google", "microsoft"] }),
  updatedAt: ts("updated_at"),
});

export const REVIEW_MODES = ["rate_first", "assisted"] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  seniority: text("seniority").notNull(),
  lengthMinutes: integer("length_minutes").notNull(),
  language: text("language").notNull(),
  status: text("status", { enum: ["draft", "published"] }).notNull().default("draft"),
  guide: text("guide", { mode: "json" }).$type<Guide>().notNull(),
  guideSource: text("guide_source").notNull().default("template"),
  createdAt: ts("created_at").notNull(),
  updatedAt: ts("updated_at").notNull(),
  archivedAt: ts("archived_at"),
  /** "rate_first": a reviewer sees no AI number until they have rated. "assisted": AI numbers are shown from the start. */
  reviewMode: text("review_mode", { enum: REVIEW_MODES }).notNull().default("rate_first"),
  /** How the job's interview rounds are run: all in one session, planned stages with date windows, or unlocked one by one. */
  stageMode: text("stage_mode", { enum: STAGE_MODES }).notNull().default("combined"),
  /** The stage plan. Null: one implicit stage holding every round. */
  stages: text("stages", { mode: "json" }).$type<StageDef[]>(),
  /**
   * Retired: the per-job recording switch. Every AI interview is now recorded whenever the server is ready
   * (src/lib/recording/availability.ts), and no code reads or writes this. Kept so no migration is needed; old rows may hold true.
   */
  recordSession: integer("record_session", { mode: "boolean" }).notNull().default(false),
});

/**
 * One person's progress through a job: groups the sessions (candidates rows) of that person. Holds no name or email:
 * identity lives on the session rows (design-v2 D1). `stages` is the plan frozen when the person was invited.
 */
export const applications = sqliteTable(
  "applications",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id").notNull().references(() => jobs.id),
    mode: text("mode", { enum: STAGE_MODES }).notNull().default("combined"),
    stages: text("stages", { mode: "json" }).$type<StageDef[]>(),
    /** A cache of the value derived from the session states; a check asserts they agree. */
    status: text("status", { enum: ["active", "rejected", "shortlisted", "closed"] }).notNull().default("active"),
    closedAt: ts("closed_at"),
    purgeAfter: ts("purge_after"),
    createdAt: ts("created_at").notNull(),
    deletedAt: ts("deleted_at"),
    /** Client-supplied key that makes a repeated invite submit a no-op. */
    idempotencyKey: text("idempotency_key"),
  },
  (t) => [index("applications_job").on(t.jobId), index("applications_purge").on(t.purgeAfter), uniqueIndex("applications_idem").on(t.jobId, t.idempotencyKey)],
);

export const candidates = sqliteTable(
  "candidates",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id").notNull().references(() => jobs.id),
    name: text("name").notNull(),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull(),
    tokenExpiresAt: ts("token_expires_at").notNull(),
    tokenConsumedAt: ts("token_consumed_at"),
    sessionHash: text("session_hash"),
    status: text("status", { enum: ["invited", "started", "completed"] }).notNull().default("invited"),
    consentAt: ts("consent_at"),
    /** Always "voice" now. "text" is only on interviews taken by typing before typed answers were retired. */
    mode: text("mode", { enum: ["voice", "text"] }),
    startedAt: ts("started_at"),
    lastSeenAt: ts("last_seen_at"),
    pausedMs: integer("paused_ms").notNull().default(0),
    completedAt: ts("completed_at"),
    endedReason: text("ended_reason"),
    state: text("state", { mode: "json" }).$type<InterviewState>(),
    decision: text("decision", { enum: ["shortlist", "hold", "reject", "proceed"] }),
    decisionAt: ts("decision_at"),
    decisionBy: text("decision_by"),
    note: text("note"),
    reviewerScores: text("reviewer_scores", { mode: "json" }).$type<Record<string, number>>(),
    purgeAfter: ts("purge_after"),
    deletedAt: ts("deleted_at"),
    createdAt: ts("created_at").notNull(),
    /** Set while a turn is being generated; stops overlapping turns. */
    turnStartedAt: ts("turn_started_at"),
    /** Per-interview usage counters that cap paid speech and avatar calls. */
    ttsChars: integer("tts_chars").notNull().default(0),
    sttCalls: integer("stt_calls").notNull().default(0),
    avatarSessions: integer("avatar_sessions").notNull().default(0),
    reportStatus: text("report_status", { enum: ["none", "pending", "ready", "failed"] }).notNull().default("none"),
    reportError: text("report_error"),
    reportAttempts: integer("report_attempts").notNull().default(0),
    reportRequestedAt: ts("report_requested_at"),
    reopenedCount: integer("reopened_count").notNull().default(0),
    /** Time allowance as a percentage of the planned length (100 = standard, 150 = 50% extra time). */
    timeFactor: integer("time_factor").notNull().default(100),
    /** Retired: typed answers were an adjustment a recruiter could allow. Interviews are voice and video only, and no code reads or writes it. Kept so no migration is needed; old rows may still hold true. */
    allowText: integer("allow_text", { mode: "boolean" }).notNull().default(false),
    /** Set when the candidate asked, from the lobby, to answer by typing. No longer written now that typed answers are retired; old rows may hold it. */
    adjustmentRequestedAt: ts("adjustment_requested_at"),
    /** Version of the candidate notice that was on screen when consent was given. */
    noticeVersion: text("notice_version"),
    /** "ai": interview with Anna on our page. "meeting": a person interviews on a meeting platform and the transcript is imported. */
    kind: text("kind", { enum: ["ai", "meeting"] }).notNull().default("ai"),
    meetingProvider: text("meeting_provider", { enum: ["lark", "microsoft", "google", "zoom"] }),
    /** Join link of the meeting, shown to the candidate when it is an https link. */
    meetingRef: text("meeting_ref"),
    /** What the transcript is fetched by when it differs from the join link (Lark Minutes link, Zoom meeting UUID). */
    transcriptRef: text("transcript_ref"),
    /** When the meeting is planned, if known. Shown to the candidate. */
    meetingAt: ts("meeting_at"),
    /** Set when the candidate declined transcript processing for a meeting interview. */
    consentDeclinedAt: ts("consent_declined_at"),
    /** Set, in the same batch as the erasure, when a meeting stage's candidate withdrew consent after the import (stage-scoped). Cleared when the whole application is erased. */
    consentWithdrawnAt: ts("consent_withdrawn_at"),
    transcriptImportedAt: ts("transcript_imported_at"),
    /** "file" or the provider the transcript came from. */
    transcriptSource: text("transcript_source"),
    /** Blind second rating: "requested" when the random draw picked this interview, "done" once a second person has rated every competency. */
    secondRating: text("second_rating", { enum: ["requested", "done"] }),
    /** The uniform [0,1) number behind that draw, kept so the draw can be checked later. Null until the first rating. */
    secondRatingDraw: real("second_rating_draw"),
    /** Null: an implicit one-stage combined application (an older build may still insert such rows). */
    applicationId: text("application_id").references(() => applications.id),
    stageIndex: integer("stage_index").notNull().default(0),
    stageId: text("stage_id"),
    /** Start window, UTC ms: a candidate may start when openAt <= now < closeAt. */
    openAt: ts("open_at"),
    closeAt: ts("close_at"),
    cancelledAt: ts("cancelled_at"),
    missedAt: ts("missed_at"),
    unlockedAt: ts("unlocked_at"),
    unlockedBy: text("unlocked_by"),
    /** When a recruiter was handed this session's link. Null: a stage row exists but its link was never issued (sendNextLink mints it once). */
    linkIssuedAt: ts("link_issued_at"),
    /**
     * Whether this interview is recorded, frozen at Join with the notice the candidate accepted: "on" (camera when there is
     * one, and both voices; every AI interview while the server is ready to record) or "off". Null: never joined. Each piece
     * says whether it has video.
     */
    recording: text("recording", { enum: ["off", "on"] }),
  },
  (t) => [
    // A cancelled row stays; a re-advance creates a new row at the same index.
    uniqueIndex("candidates_app_stage").on(t.applicationId, t.stageIndex).where(sql`${t.cancelledAt} IS NULL`),
    uniqueIndex("candidates_token_hash").on(t.tokenHash),
    index("candidates_job").on(t.jobId),
    index("candidates_status").on(t.status),
    index("candidates_purge").on(t.purgeAfter),
  ],
);

/** Calendar invitations sent for a candidate. Holds ids only: never the link or token. */
export const calendarEvents = sqliteTable(
  "calendar_events",
  {
    id: text("id").primaryKey(),
    candidateId: text("candidate_id").notNull().references(() => candidates.id),
    provider: text("provider", { enum: ["lark", "google", "microsoft"] }).notNull(),
    eventId: text("event_id").notNull(),
    calendarId: text("calendar_id").notNull(),
    startsAt: ts("starts_at").notNull(),
    endsAt: ts("ends_at").notNull(),
    timeZone: text("time_zone").notNull(),
    /** Whose calendar the event was made for, as "<provider>:<their id there>". Null for events made before this was recorded. */
    organizerRef: text("organizer_ref"),
    /** That person's name as the calendar knows it, for the list of upcoming interviews. */
    organizerName: text("organizer_name"),
    createdAt: ts("created_at").notNull(),
    cancelledAt: ts("cancelled_at"),
  },
  (t) => [index("calendar_events_candidate").on(t.candidateId)],
);

export const turns = sqliteTable(
  "turns",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    candidateId: text("candidate_id").notNull().references(() => candidates.id),
    seq: integer("seq").notNull(),
    role: text("role", { enum: ["interviewer", "candidate"] }).notNull(),
    roundId: text("round_id").notNull(),
    text: text("text").notNull(),
    tMs: integer("t_ms").notNull(), // ms of active interview time
    durationMs: integer("duration_ms"), // spoken answer length, voice mode only
    // voice: transcribed by the server (/api/stt receipt verified); device: transcribed in the candidate's browser, not checked by the server; text: typed (old interviews only: typed answers are retired).
    source: text("source", { enum: ["voice", "text", "device"] }),
    /**
     * Server clock when the turn's request arrived: the end of a candidate's answer, or just before the interviewer starts
     * speaking. Lines the turn up with the recording, which `tMs` cannot (it leaves out dropped-connection time). Null on
     * rows written before recording existed and on imported meeting transcripts.
     */
    at: ts("at"),
  },
  (t) => [uniqueIndex("turns_candidate_seq").on(t.candidateId, t.seq)],
);

/**
 * open: registered, upload on its way. uploaded: the file arrived. ready: processed. lost: never arrived. failed: could not
 * be processed. unrecorded: the candidate's browser could not record from this point on (no recorder, no type it can
 * record, or the recorder would not start); a marker with no file, so the review page can say so.
 */
export const RECORDING_PIECE_STATES = ["open", "uploaded", "ready", "lost", "failed", "unrecorded"] as const;
export type RecordingPieceState = (typeof RECORDING_PIECE_STATES)[number];

/** One interviewer sentence that did not reach the recording's sound (browser speech, a failed fetch): filled in by the server. */
export type UnmixedSentence = { seq: number; n: number; sig: string; text: string; offsetMs: number };
/** The HLS lines ffmpeg wrote for one processed piece: its init section and its fragments, addressed by byte range. */
export type PiecePlaylist = { map: string; fragments: { duration: number; range: string }[] };

/**
 * A recorded stretch of an interview, about two minutes: one complete file from the candidate's browser, converted on its
 * own into a seekable HLS fMP4 file. The recording is the pieces in order; gaps between them are shown, not hidden.
 */
export const recordingPieces = sqliteTable(
  "recording_pieces",
  {
    id: text("id").primaryKey(),
    candidateId: text("candidate_id").notNull().references(() => candidates.id),
    seq: integer("seq").notNull(),
    /** Where the browser's file was uploaded; cleared once the processed file exists. */
    rawPath: text("raw_path"),
    /** The processed, seekable file. Null until processed. */
    path: text("path"),
    mime: text("mime"),
    /** Server clock: `endedAt` is when the browser reported the piece finished; `startedAt` = endedAt − duration once processed. */
    startedAt: ts("started_at"),
    endedAt: ts("ended_at"),
    durationMs: integer("duration_ms"),
    bytes: integer("bytes"),
    hasVideo: integer("has_video", { mode: "boolean" }).notNull().default(true),
    playlist: text("playlist", { mode: "json" }).$type<PiecePlaylist>(),
    /** Sentences to fill in; emptied once mixed. `filled` keeps how many were recreated, for the review page. */
    unmixed: text("unmixed", { mode: "json" }).$type<UnmixedSentence[]>(),
    filled: integer("filled").notNull().default(0),
    state: text("state", { enum: RECORDING_PIECE_STATES }).notNull().default("open"),
    attempts: integer("attempts").notNull().default(0),
    /** When a process took this piece to work on it. Another may take it only once this is older than the claim lease. */
    claimedAt: ts("claimed_at"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [uniqueIndex("recording_pieces_candidate_seq").on(t.candidateId, t.seq), index("recording_pieces_state").on(t.state)],
);

/**
 * Stored files waiting to be deleted. Erasure writes here in its own step and never waits on the storage provider; the
 * maintenance job retries until the delete succeeds. Holds a path only: no candidate id, no name.
 */
export const blobDeletions = sqliteTable(
  "blob_deletions",
  {
    path: text("path").primaryKey(),
    attempts: integer("attempts").notNull().default(0),
    nextAt: ts("next_at").notNull(),
  },
  (t) => [index("blob_deletions_next").on(t.nextAt)],
);

export const INTEGRITY_TYPES = ["tab_blur", "tab_hidden", "window_blur", "paste", "copy", "shortcut", "typed_text", "extra_display", "long_silence", "camera_off", "connection_lost", "ai_instruction"] as const;
export type IntegrityType = (typeof INTEGRITY_TYPES)[number];

export const integrityEvents = sqliteTable(
  "integrity_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    candidateId: text("candidate_id").notNull().references(() => candidates.id),
    type: text("type", { enum: INTEGRITY_TYPES }).notNull(),
    tMs: integer("t_ms").notNull(),
    detail: text("detail"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("integrity_candidate").on(t.candidateId)],
);

export const reports = sqliteTable("reports", {
  candidateId: text("candidate_id").primaryKey().references(() => candidates.id),
  report: text("report", { mode: "json" }).$type<StoredReport>().notNull(),
  source: text("source").notNull(), // model slug or "heuristic"
  createdAt: ts("created_at").notNull(),
});

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    actor: text("actor").notNull(), // recruiter email, "system", or "candidate"
    action: text("action").notNull(),
    candidateId: text("candidate_id"),
    jobId: text("job_id"),
    detail: text("detail"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("audit_candidate").on(t.candidateId), index("audit_created").on(t.createdAt)],
);

/** Fixed-window counters for rate limits, shared by every server process. */
export const rateLimits = sqliteTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetAt: ts("reset_at").notNull(),
});

export const USER_ROLES = ["admin", "recruiter"] as const;
export type UserRole = (typeof USER_ROLES)[number];

/**
 * Staff accounts, one per person, so the audit log tells people apart. The login in
 * RECRUITER_EMAIL / RECRUITER_PASSWORD_HASH is not a row here: it stays the bootstrap administrator.
 */
export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(), // lower-cased by the application
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(), // scrypt, "salt:hash" in hex
    role: text("role").$type<UserRole>().notNull().default("recruiter"),
    createdAt: ts("created_at").notNull(),
    createdBy: text("created_by").notNull(), // email of the administrator who created the account
    disabledAt: ts("disabled_at"),
    passwordChangedAt: ts("password_changed_at").notNull(),
  },
  (t) => [uniqueIndex("users_email").on(t.email)],
);

/** Recruiter sessions, so signing out or changing credentials ends them server-side. */
export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    createdAt: ts("created_at").notNull(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
    userId: text("user_id").references(() => users.id), // null for the bootstrap administrator
  },
  (t) => [index("sessions_user").on(t.userId)],
);

/**
 * Reviewer ratings, append-only: a row is never updated (a trigger in migration 0009 refuses it) and is
 * deleted only when the candidate's data is erased. A re-rating is a new row; the latest wins for display.
 */
export const ratings = sqliteTable(
  "ratings",
  {
    id: text("id").primaryKey(),
    candidateId: text("candidate_id").notNull().references(() => candidates.id),
    jobId: text("job_id").notNull().references(() => jobs.id),
    competencyId: text("competency_id").notNull(),
    /** 1-5, or null for "no evidence". */
    score: integer("score"),
    raterEmail: text("rater_email").notNull(),
    /** Null for the bootstrap administrator, who is not a row in users. */
    raterUserId: text("rater_user_id"),
    role: text("role", { enum: ["first", "second"] }).notNull(),
    /** When this rater first saw AI numbers for this candidate, if they had before this rating. Null: rated blind. */
    sawAiAt: ts("saw_ai_at"),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("ratings_candidate").on(t.candidateId), index("ratings_job_role").on(t.jobId, t.role)],
);

/** The first time each rater was shown AI numbers for a candidate. Insert-only; erased with the candidate. */
export const aiViews = sqliteTable(
  "ai_views",
  {
    id: text("id").primaryKey(),
    candidateId: text("candidate_id").notNull().references(() => candidates.id),
    /** The rater's user id, or "email:<address>" for the bootstrap administrator. */
    viewerKey: text("viewer_key").notNull(),
    firstAt: ts("first_at").notNull(),
  },
  (t) => [uniqueIndex("ai_views_candidate_viewer").on(t.candidateId, t.viewerKey)],
);

/**
 * Aggregate agreement figures from the agreement report. No candidate id, no text, nobody's name:
 * these rows outlive the erasure of the ratings they were computed from.
 */
export const agreementSnapshots = sqliteTable(
  "agreement_snapshots",
  {
    id: text("id").primaryKey(),
    /** UTC months (YYYY-MM), first and last inclusive: the ratings that were counted. Periods are merged until each holds at least 5 pairs. */
    periodStart: text("period_start").notNull(),
    periodEnd: text("period_end").notNull(),
    /** A competency id, or "*" for all competencies pooled. */
    competencyId: text("competency_id").notNull(),
    statistic: text("statistic").notNull(), // "icc_2_1" (a = first rater, b = second) or "ai_minus_first" (a = AI score, b = first rater)
    nPairs: integer("n_pairs").notNull(),
    raters: integer("raters").notNull(),
    /** Moment sums over the n pairs (a, b are the two scores compared): enough to recompute ICC, kappa and mean differences, and to merge periods. */
    sa: real("sa").notNull().default(0),
    sb: real("sb").notNull().default(0),
    saa: real("saa").notNull().default(0),
    sbb: real("sbb").notNull().default(0),
    sab: real("sab").notNull().default(0),
    /** Null when there were too few pairs to report a number. */
    estimate: real("estimate"),
    ciLow: real("ci_low"),
    ciHigh: real("ci_high"),
    retentionDays: integer("retention_days").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [uniqueIndex("agreement_snapshots_period").on(t.periodStart, t.periodEnd, t.competencyId, t.statistic)],
);

export type Rating = typeof ratings.$inferSelect;

export type Job = typeof jobs.$inferSelect;
export type Candidate = typeof candidates.$inferSelect;
export type Turn = typeof turns.$inferSelect;
export type RecordingPiece = typeof recordingPieces.$inferSelect;
export type IntegrityEvent = typeof integrityEvents.$inferSelect;
export type Settings = typeof settings.$inferSelect;
export type AuditEntry = typeof auditLog.$inferSelect;
