// Types for multi-stage interviews. Pure types and constants: no imports of the database, so UI code can import this file freely.
// Design: .mission/stages/artifacts/design-v1.md. Interface for the UI: .mission/stages/artifacts/ui-interface.md.

export const STAGE_MODES = ["combined", "scheduled", "gated"] as const;
export type StageMode = (typeof STAGE_MODES)[number];

export const STAGE_KINDS = ["ai", "meeting"] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

export type StageProvider = "lark" | "google" | "microsoft" | "zoom";

/** One stage of a job's plan: a group of guide rounds that runs as its own session. */
export type StageDef = {
  id: string;
  title: string;
  roundIds: string[];
  kind: StageKind;
  provider?: StageProvider;
  lengthMin: number;
  /** Competency or topic names the recruiter wants a later AI stage to probe again. Plain text, no scores. */
  gaps?: string[];
};

/** `fallback` is true when the guide lacks a round type the preset needs, so the preset is one session instead. */
export type StagePreset = { id: string; label: string; stages: StageDef[]; fallback?: boolean };

/** A stage's session state. See the transition table in design-v1.md. */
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
  // Events the code already had that design-v1's table left out (a3-critic section 2.1).
  "recruiter_reopen",
  "recruiter_regenerate_link",
  // A meeting stage's candidate withdraws consent to the transcript (at the consent step or after the import). Stage-scoped
  // (owner decision D-S1): that stage's transcript and notes are erased and the stage ends. Every other withdrawal is `candidate_withdraws`.
  "meeting_withdraw_consent",
  "import_transcript",
  "recruiter_clear_decision",
  "recruiter_close_application",
] as const;
export type StageEvent = (typeof STAGE_EVENTS)[number];

/** The decision values a recruiter can record on a stage. Only a recruiter click writes one. */
export type StageDecision = "proceed" | "hold" | "reject" | "shortlist";

export type LinkState = "none" | "unsent" | "sent" | "waiting_window" | "expired" | "voided";

/** What the UI should offer next. Computed on the server so the UI never derives workflow rules. */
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
  /** True on a missed stage the recruiter may reschedule. */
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
  /** UTC ms of the event we are waiting on (candidate's window, or when the stage finished for a recruiter). */
  waitingSince?: number;
  nextAction: NextAction;
};

/** How the recruiter hands over a stage link: copy it, or send a calendar invitation where a provider is configured. */
export type SendVia = "link" | "calendar";

/** One application seen from the recruiter's candidate page. A combined application has exactly one stage. */
export type ApplicationView = {
  applicationId: string;
  jobId: string;
  name: string;
  mode: StageMode;
  status: "active" | "rejected" | "shortlisted" | "closed";
  /** Only stages that have a session (a candidate id). In gated mode that is just the stages sent so far. */
  stages: (PipelineStage & { candidateId: string; isFinal: boolean })[];
  /** How many stages the plan has, including the ones with no session yet. More than 1 means a multi-stage application: use this, not `stages.length`. */
  stageCount?: number;
  /** Stages of the plan that have no session yet (gated mode, before Advance), with the plan's titles. Empty for a viewer who is blind on a stage. */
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
  /** Meeting stages only: where the candidate's transcript consent stands. `withdrawn` wins over `declined` over `agreed`. */
  meetingConsent?: "pending" | "agreed" | "declined" | "withdrawn";
  /** True when any stage of the application is a meeting stage (the AI stages' pages say where to withdraw from). */
  /** Number of distinct meeting providers across the application's meeting stages (a meeting stage with no provider counts as one unknown platform). 0 when there is none. */
  meetingPlatformCount?: number;
  hasMeetingStage?: boolean; // always set by loadStageContext; optional in the type only so t78's fixtures (tests/uiux) still compile
};

/** `nextCandidateId` is set by Advance when it unlocked the next stage's session (gated mode), so the "send the next link" sheet can open at once. */
export type StageResult = { ok: boolean; error?: string; nextCandidateId?: string };

/**
 * Options of a stage decision. The actions also accept a bare string for `note` (the shape in ui-interface.md).
 * `confirmed` is required by `rejectStage` on a multi-stage application (the UI shows the consequences first).
 * `acknowledged` is required to decide an interrupted stage (connection_lost, time_limit).
 */
/** `userId` is the deciding recruiter's account id (null for the bootstrap administrator): the blind-rater rule needs it to tell raters apart. */
export type DecideOpts = {
  note?: string;
  confirmed?: boolean;
  acknowledged?: boolean;
  userId?: string | null;
  /**
   * Single-stage applications only: change a recorded decision to another in ONE conditional batch (the machine is asked from
   * the cleared state first, so a refused change keeps the old decision). Ignored on multi-stage applications.
   */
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
  /** Zone the recruiter entered the windows in (IANA). Refused when unknown; never falls back to UTC. */
  timeZone?: string;
  /** Client-supplied key: a repeat submit with the same key returns the same application. */
  idempotencyKey?: string;
  /** Extra time in percent of standard (100, 125, 150, 200) applied to every AI session of the application. */
  timeFactor?: number;
  /** Adjustment: the candidate may type answers in AI sessions. */
  allowText?: boolean;
  /** Per meeting stage: join link and whether a calendar invitation goes out for it. */
  meeting?: { stageId: string; ref?: string; sendInvitation?: boolean }[];
  /** The candidate's own IANA zone; used only in the invitation text, never for window validation. */
  candidateTimeZone?: string;
};

export type InviteApplicantResult = StageResult & {
  applicationId?: string;
  firstLink?: string;
  duplicateOf?: string[];
  /** Outcome of the calendar invitation(s) the recruiter asked for. A failure never loses the link. */
  calendar?: { ok: boolean; message: string };
};

/** Days a stage may wait before the pipeline marks it stalled. */
export const STALLED_DAYS = 5;
