import { sql } from "drizzle-orm";
import { sqliteTable, text, integer, real, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import { STAGE_MODES, type StageDef } from "@/lib/stages/types";
import type { Guide } from "@/lib/guide/schema";
import type { InterviewState } from "@/lib/interview/state";
import { timestampMs } from "./columns";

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
  createdAt: timestampMs("created_at").notNull(),
  updatedAt: timestampMs("updated_at").notNull(),
  archivedAt: timestampMs("archived_at"),
  /** "rate_first": a reviewer sees no AI number until they have rated. "assisted": AI numbers are shown from the start. */
  reviewMode: text("review_mode", { enum: REVIEW_MODES }).notNull().default("rate_first"),
  /** How the rounds are run: all in one session, planned stages with date windows, or unlocked one by one. */
  stageMode: text("stage_mode", { enum: STAGE_MODES }).notNull().default("combined"),
  /** Null: one implicit stage holding every round. */
  stages: text("stages", { mode: "json" }).$type<StageDef[]>(),
  /** Retired: nothing reads or writes it. */
  recordSession: integer("record_session", { mode: "boolean" }).notNull().default(false),
});

/** One person's progress through a job: groups that person's sessions (candidates rows). `stages` is the plan frozen at invite. */
export const applications = sqliteTable(
  "applications",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id").notNull().references(() => jobs.id),
    mode: text("mode", { enum: STAGE_MODES }).notNull().default("combined"),
    stages: text("stages", { mode: "json" }).$type<StageDef[]>(),
    /** Cached value derived from the session states. */
    status: text("status", { enum: ["active", "rejected", "shortlisted", "closed"] }).notNull().default("active"),
    closedAt: timestampMs("closed_at"),
    purgeAfter: timestampMs("purge_after"),
    createdAt: timestampMs("created_at").notNull(),
    deletedAt: timestampMs("deleted_at"),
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
    tokenExpiresAt: timestampMs("token_expires_at").notNull(),
    tokenConsumedAt: timestampMs("token_consumed_at"),
    sessionHash: text("session_hash"),
    status: text("status", { enum: ["invited", "started", "completed"] }).notNull().default("invited"),
    consentAt: timestampMs("consent_at"),
    /** "text" only on old interviews taken by typing. */
    mode: text("mode", { enum: ["voice", "text"] }),
    startedAt: timestampMs("started_at"),
    lastSeenAt: timestampMs("last_seen_at"),
    pausedMs: integer("paused_ms").notNull().default(0),
    completedAt: timestampMs("completed_at"),
    endedReason: text("ended_reason"),
    state: text("state", { mode: "json" }).$type<InterviewState>(),
    decision: text("decision", { enum: ["shortlist", "hold", "reject", "proceed"] }),
    decisionAt: timestampMs("decision_at"),
    decisionBy: text("decision_by"),
    note: text("note"),
    reviewerScores: text("reviewer_scores", { mode: "json" }).$type<Record<string, number>>(),
    purgeAfter: timestampMs("purge_after"),
    deletedAt: timestampMs("deleted_at"),
    createdAt: timestampMs("created_at").notNull(),
    /** Set while a turn is being generated. */
    turnStartedAt: timestampMs("turn_started_at"),
    /** Per-interview usage counters that cap paid speech and avatar calls. */
    ttsChars: integer("tts_chars").notNull().default(0),
    sttCalls: integer("stt_calls").notNull().default(0),
    avatarSessions: integer("avatar_sessions").notNull().default(0),
    reportStatus: text("report_status", { enum: ["none", "pending", "ready", "failed"] }).notNull().default("none"),
    reportError: text("report_error"),
    reportAttempts: integer("report_attempts").notNull().default(0),
    reportRequestedAt: timestampMs("report_requested_at"),
    reopenedCount: integer("reopened_count").notNull().default(0),
    /** Time allowance as a percentage of the planned length (100 = standard, 150 = 50% extra time). */
    timeFactor: integer("time_factor").notNull().default(100),
    /** Retired: old rows may still hold true. */
    allowText: integer("allow_text", { mode: "boolean" }).notNull().default(false),
    /** Retired: old rows may still hold it. */
    adjustmentRequestedAt: timestampMs("adjustment_requested_at"),
    /** Version of the candidate notice on screen when consent was given. */
    noticeVersion: text("notice_version"),
    /** "ai": interview with Anna on our page. "meeting": a person interviews on a meeting platform and the transcript is imported. */
    kind: text("kind", { enum: ["ai", "meeting"] }).notNull().default("ai"),
    meetingProvider: text("meeting_provider", { enum: ["lark", "microsoft", "google", "zoom"] }),
    /** Join link of the meeting. */
    meetingRef: text("meeting_ref"),
    /** What the transcript is fetched by when it differs from the join link (Lark Minutes link, Zoom meeting UUID). */
    transcriptRef: text("transcript_ref"),
    meetingAt: timestampMs("meeting_at"),
    /** When the AI interview takes place: the time the recruiter set or the candidate picked. The link offers it as a calendar event. */
    scheduledAt: timestampMs("scheduled_at"),
    /** "anytime": the candidate starts whenever they like before the link expires. "fixed": the recruiter set scheduledAt. "pick": the candidate picks scheduledAt inside pickWindows. */
    timing: text("timing", { enum: ["anytime", "fixed", "pick"] }).notNull().default("anytime"),
    /** For "pick": the windows the recruiter offered, UTC ms, sorted. */
    pickWindows: text("pick_windows", { mode: "json" }).$type<{ from: number; to: number }[]>(),
    /** Set when the candidate declined transcript processing for a meeting interview. */
    consentDeclinedAt: timestampMs("consent_declined_at"),
    /** Set when a meeting stage's candidate withdrew consent after the import. Cleared when the whole application is erased. */
    consentWithdrawnAt: timestampMs("consent_withdrawn_at"),
    transcriptImportedAt: timestampMs("transcript_imported_at"),
    /** "file" or the provider the transcript came from. */
    transcriptSource: text("transcript_source"),
    /** Blind second rating: "requested" when the random draw picked this interview, "done" once a second person rated every competency. */
    secondRating: text("second_rating", { enum: ["requested", "done"] }),
    /** The uniform [0,1) number behind that draw. Null until the first rating. */
    secondRatingDraw: real("second_rating_draw"),
    /** Null: an implicit one-stage combined application. */
    applicationId: text("application_id").references(() => applications.id),
    stageIndex: integer("stage_index").notNull().default(0),
    stageId: text("stage_id"),
    /** Start window, UTC ms: a candidate may start when openAt <= now < closeAt. */
    openAt: timestampMs("open_at"),
    closeAt: timestampMs("close_at"),
    cancelledAt: timestampMs("cancelled_at"),
    missedAt: timestampMs("missed_at"),
    unlockedAt: timestampMs("unlocked_at"),
    unlockedBy: text("unlocked_by"),
    /** When a recruiter was handed this session's link. Null: the link was never issued. */
    linkIssuedAt: timestampMs("link_issued_at"),
    /** Whether this interview is recorded, frozen at Join. Null: never joined. */
    recording: text("recording", { enum: ["off", "on"] }),
  },
  (t) => [
    uniqueIndex("candidates_app_stage").on(t.applicationId, t.stageIndex).where(sql`${t.cancelledAt} IS NULL`),
    uniqueIndex("candidates_token_hash").on(t.tokenHash),
    index("candidates_job").on(t.jobId),
    index("candidates_status").on(t.status),
    index("candidates_purge").on(t.purgeAfter),
  ],
);

/** Calendar invitations sent for a candidate. */
export const calendarEvents = sqliteTable(
  "calendar_events",
  {
    id: text("id").primaryKey(),
    candidateId: text("candidate_id").notNull().references(() => candidates.id),
    provider: text("provider", { enum: ["lark", "google", "microsoft"] }).notNull(),
    eventId: text("event_id").notNull(),
    calendarId: text("calendar_id").notNull(),
    startsAt: timestampMs("starts_at").notNull(),
    endsAt: timestampMs("ends_at").notNull(),
    timeZone: text("time_zone").notNull(),
    /** Whose calendar the event was made for, as "<provider>:<their id there>". */
    organizerRef: text("organizer_ref"),
    /** That person's name as the calendar knows it. */
    organizerName: text("organizer_name"),
    createdAt: timestampMs("created_at").notNull(),
    cancelledAt: timestampMs("cancelled_at"),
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
    durationMs: integer("duration_ms"), // spoken answer length
    // voice: transcribed by the server. device: transcribed in the candidate's browser. text: typed (old interviews only).
    source: text("source", { enum: ["voice", "text", "device"] }),
    /** Server clock when the turn's request arrived. Null on rows from before recording and on imported meeting transcripts. */
    at: timestampMs("at"),
  },
  (t) => [uniqueIndex("turns_candidate_seq").on(t.candidateId, t.seq)],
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
    createdAt: timestampMs("created_at").notNull(),
  },
  (t) => [index("integrity_candidate").on(t.candidateId)],
);

export type Job = typeof jobs.$inferSelect;
export type Candidate = typeof candidates.$inferSelect;
export type Turn = typeof turns.$inferSelect;
