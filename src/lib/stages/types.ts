// Types and constants for multi-stage interviews. No database imports.

export const STAGE_MODES = ["combined", "scheduled", "gated"] as const;
export type StageMode = (typeof STAGE_MODES)[number];

export type StageKind = "ai" | "meeting";

export type StageProvider = "lark" | "google" | "microsoft" | "zoom";

/** One stage of a job's plan: a group of guide rounds that runs as its own session. */
export type StageDef = {
  id: string;
  title: string;
  roundIds: string[];
  kind: StageKind;
  provider?: StageProvider;
  lengthMin: number;
  /** Competency or topic names a later AI stage should probe again. Plain text, no scores. */
  gaps?: string[];
};

/** `fallback` is true when the guide lacks a round type the preset needs, so the preset is one session instead. */
export type StagePreset = { id: string; label: string; stages: StageDef[]; fallback?: boolean };

export const STAGE_STATES = ["planned", "open", "started", "completed", "advanced", "held", "rejected", "shortlisted", "missed", "cancelled"] as const;
export type StageState = (typeof STAGE_STATES)[number];

export const STAGE_EVENTS = [
  "window_opens",
  "window_closes",
  "candidate_starts",
  "candidate_finishes",
  "recruiter_advance",
  "recruiter_hold",
  "recruiter_reject",
  "recruiter_shortlist",
  "recruiter_reschedule",
  "recruiter_cancel",
  "candidate_withdraws",
  "recruiter_reopen",
  "recruiter_regenerate_link",
  "meeting_withdraw_consent",
  "import_transcript",
  "recruiter_clear_decision",
  "recruiter_close_application",
] as const;
export type StageEvent = (typeof STAGE_EVENTS)[number];

export type StageDecision = "proceed" | "hold" | "reject" | "shortlist";

type LinkState = "none" | "unsent" | "sent" | "waiting_window" | "expired" | "voided";

export type NextAction = "review" | "advance" | "send_link" | "reschedule" | null;

export type WaitingOn = "candidate" | "recruiter" | "scheduled" | null;

export type PipelineStage = {
  n: number;
  title: string;
  kind: StageKind;
  state: StageState;
  dateWindow?: { openAt: number; closeAt: number };
  /** Omitted for a blind second rater. */
  decision?: StageDecision;
  linkState: LinkState;
  stalledDays?: number;
  candidateId?: string;
  canReschedule?: boolean;
};

export type ApplicationStatus = "active" | "rejected" | "shortlisted" | "closed";

export type PipelineRow = {
  applicationId: string;
  name: string;
  email: string;
  status: ApplicationStatus;
  stages: PipelineStage[];
  waitingOn: WaitingOn;
  /** UTC ms of the event being waited on: the candidate's window, or when the stage finished for a recruiter. */
  waitingSince?: number;
  nextAction: NextAction;
};

export type SendVia = "link" | "calendar";

/** One application seen from the recruiter's candidate page. A combined application has exactly one stage. */
export type ApplicationView = {
  applicationId: string;
  jobId: string;
  name: string;
  mode: StageMode;
  status: ApplicationStatus;
  /** Only stages that have a session. In gated mode that is just the stages sent so far. */
  stages: (PipelineStage & { candidateId: string; isFinal: boolean })[];
  /** Stages in the plan, including those with no session yet. More than 1 means a multi-stage application. */
  stageCount?: number;
  /** Plan stages that have no session yet. Empty for a viewer who is blind on a stage. */
  planned?: { n: number; title: string; kind: PipelineStage["kind"] }[];
  nextAction: NextAction;
  /** Same definition as StageContext.meetingPlatformCount. Absent for a viewer who is blind on a stage. */
  meetingPlatformCount?: number;
};

/** What a candidate's stage link needs. Undefined for combined and single-stage applications. */
export type StageContext = {
  stageN: number;
  stageM: number;
  title: string;
  windowStart?: number;
  windowEnd?: number;
  agencyTz: string;
  view: "open" | "not_open_yet" | "closed" | "confirming" | "cancelled" | "done" | "withdrawn";
  nextStepKind: "none" | "contact_if_next" | "next_planned";
  nextStageStart?: number;
  /** A meeting stage's planned time (UTC ms). */
  plannedStart?: number;
  /** The stage's own length in minutes, from the frozen plan. */
  lengthMin?: number;
  /** Only on a finished stage's closing page. */
  nextStageTitle?: string;
  /** Meeting stages only. `withdrawn` wins over `declined` over `agreed`. */
  meetingConsent?: "pending" | "agreed" | "declined" | "withdrawn";
  /** Distinct meeting providers across the application's meeting stages; a meeting stage with no provider counts as one. */
  meetingPlatformCount?: number;
  /** True when any stage of the application is a meeting stage. */
  hasMeetingStage?: boolean;
};

/** `nextCandidateId` is the next stage's session that Advance unlocked (gated mode). */
export type StageResult = { ok: boolean; error?: string; nextCandidateId?: string };

export type DecideOpts = {
  note?: string;
  /** Required to reject on a multi-stage application. */
  confirmed?: boolean;
  /** Required to decide an interrupted stage (connection_lost, time_limit). */
  acknowledged?: boolean;
  /** The deciding recruiter's account id; null for the bootstrap administrator. */
  userId?: string | null;
  /** Single-stage applications only: change a recorded decision to another in one conditional batch. */
  replace?: boolean;
};

/** A stage's start window, UTC ms. A candidate may start when openAt <= now < closeAt. */
export type StageWindow = { stageId: string; openAt: number; closeAt: number };

export type SendNextLinkResult = StageResult & { link?: string; /** Set when the link went out as a calendar invitation. */ calendar?: { ok: boolean; message: string } };

export type InviteApplicantInput = {
  name: string;
  email: string;
  mode?: StageMode;
  stages?: StageDef[];
  windows?: StageWindow[];
  /** IANA zone the recruiter entered the windows in. */
  timeZone?: string;
  /** A repeat submit with the same key returns the same application. */
  idempotencyKey?: string;
  /** Extra time in percent of standard (100, 125, 150, 200) for every AI session of the application. */
  timeFactor?: number;
  /** Per meeting stage: join link and whether a calendar invitation goes out for it. */
  meeting?: { stageId: string; ref?: string; sendInvitation?: boolean }[];
  /** The candidate's own IANA zone, used only in the invitation text. */
  candidateTimeZone?: string;
};

export type InviteApplicantResult = StageResult & {
  applicationId?: string;
  firstLink?: string;
  duplicateOf?: string[];
  /** Outcome of the calendar invitations the recruiter asked for. */
  calendar?: { ok: boolean; message: string };
};

/** Days a stage may wait before the pipeline marks it stalled. */
export const STALLED_DAYS = 5;
