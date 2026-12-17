import type { StageEvent, StageKind, StageMode, StageState } from "./types";

// The stage state machine as a pure function: no database, no clock, no I/O.

type StageEffect =
  | "set_decision"
  | "clear_decision"
  | "create_next_stage"
  | "cancel_next_stage"
  | "cancel_later_stages"
  /** Every other session of the application that is planned, open or started. */
  | "cancel_other_sessions"
  | "void_links"
  | "cancel_calendar"
  | "clear_session_hash"
  | "mint_token"
  | "erase_stage_data"
  | "erase_application"
  | "close_application"
  | "application_rejected"
  | "application_shortlisted"
  | "recompute_retention";

export type StageCtx = {
  mode: StageMode;
  /** This is the last stage of the application. A combined application is its own last stage. */
  isFinal: boolean;
  /** The application has exactly one stage (combined, or a one-stage plan). */
  singleStage: boolean;
  kind: StageKind;
  /** True for stage 0. For later stages: the previous stage was proceeded. */
  predecessorProceeded: boolean;
  /** The next live stage has started or gone further. */
  nextStageStarted: boolean;
  /** The session ended by connection_lost or time_limit. */
  interrupted: boolean;
  acknowledged?: boolean;
  /** The recruiter saw what a reject cancels. Required to reject on a multi-stage application. */
  confirmed?: boolean;
  applicationRejected: boolean;
  applicationClosed?: boolean;
  /** For a reschedule: the new window has already opened. */
  windowOpenNow?: boolean;
  /** Meeting stage: the candidate agreed to transcript processing. */
  hasConsent?: boolean;
  /** Another session of the same application is started. */
  otherSessionStarted?: boolean;
};

export type RefusalReason =
  | "application_closed"
  | "wrong_state"
  | "predecessor_not_proceeded"
  | "final_stage"
  | "not_final_stage"
  | "confirmation_required"
  | "acknowledgement_required"
  | "next_stage_started"
  | "meeting_stage"
  | "not_meeting_stage"
  | "no_consent"
  | "multi_stage_only"
  | "single_stage_only"
  | "start_window_only"
  | "another_session_started";

type TransitionResult = { next: StageState; effects: StageEffect[] } | { refused: true; reason: RefusalReason };

const refuse = (reason: RefusalReason): TransitionResult => ({ refused: true, reason });
const ok = (next: StageState, ...effects: StageEffect[]): TransitionResult => ({ next, effects: [...effects, "recompute_retention"] });

const needsAck = (c: StageCtx) => c.interrupted && !c.acknowledged && !c.singleStage;

/** Applies `event` to a session in `state`: the next state and its effects, or the reason it is refused. */
export function transition(state: StageState, event: StageEvent, c: StageCtx): TransitionResult {
  if (event === "candidate_withdraws") return { next: state, effects: ["erase_application"] };

  const clearsSingleStageDecision = event === "recruiter_clear_decision" && c.singleStage && !c.applicationClosed;
  if ((c.applicationRejected || c.applicationClosed) && !clearsSingleStageDecision) return refuse("application_closed");

  switch (event) {
    case "window_opens":
      if (state !== "planned") return refuse("wrong_state");
      return c.predecessorProceeded ? ok("open") : refuse("predecessor_not_proceeded");

    case "window_closes":
      if (state === "planned" || state === "open") return ok("missed");
      return refuse(state === "started" ? "start_window_only" : "wrong_state");

    case "candidate_starts":
      if (c.kind === "meeting") return refuse("meeting_stage");
      if (state !== "open") return refuse("wrong_state");
      return c.otherSessionStarted ? refuse("another_session_started") : ok("started");

    case "candidate_finishes":
      return state === "started" ? ok("completed") : refuse("wrong_state");

    case "import_transcript":
      if (c.kind !== "meeting") return refuse("not_meeting_stage");
      if (state !== "open") return refuse("wrong_state");
      if (!c.predecessorProceeded) return refuse("predecessor_not_proceeded");
      return c.hasConsent ? ok("completed") : refuse("no_consent");

    case "meeting_withdraw_consent":
      if (c.kind !== "meeting") return refuse("not_meeting_stage");
      if (state !== "open" && state !== "completed") return refuse("wrong_state");
      return ok("cancelled", "erase_stage_data", "cancel_later_stages", "void_links", "cancel_calendar");

    case "recruiter_advance":
      if (c.isFinal) return refuse("final_stage");
      if (state !== "completed" && state !== "held") return refuse("wrong_state");
      if (needsAck(c)) return refuse("acknowledgement_required");
      return ok("advanced", "set_decision", "create_next_stage");

    case "recruiter_hold":
      if (state === "completed" || state === "shortlisted") return ok("held", "set_decision");
      if (state === "advanced") return c.nextStageStarted ? refuse("next_stage_started") : ok("held", "set_decision", "cancel_next_stage", "void_links", "cancel_calendar");
      return refuse("wrong_state");

    case "recruiter_shortlist":
      if (!c.isFinal) return refuse("not_final_stage");
      if (state !== "completed" && state !== "held") return refuse("wrong_state");
      if (needsAck(c)) return refuse("acknowledgement_required");
      return ok("shortlisted", "set_decision", "application_shortlisted");

    case "recruiter_reject":
      if (state === "rejected" || state === "cancelled" || state === "shortlisted") return refuse("wrong_state");
      if (!c.singleStage && !c.confirmed) return refuse("confirmation_required");
      if (needsAck(c)) return refuse("acknowledgement_required");
      return ok("rejected", "set_decision", "application_rejected", "cancel_other_sessions", "void_links", "cancel_calendar");

    case "recruiter_reschedule":
      if (state === "planned" || state === "open") return ok(state);
      if (state === "missed") return ok(c.windowOpenNow && c.predecessorProceeded ? "open" : "planned");
      return refuse("wrong_state");

    case "recruiter_cancel":
      if (state === "started") return ok("cancelled", "void_links", "cancel_calendar", "clear_session_hash");
      if (state === "planned" || state === "open" || state === "missed") return ok("cancelled", "void_links", "cancel_calendar");
      return refuse("wrong_state");

    case "recruiter_reopen":
      if (c.kind === "meeting") return refuse("meeting_stage");
      if (state === "started" || (state === "completed" && c.interrupted)) return ok("open", "mint_token", "clear_session_hash");
      return refuse("wrong_state");

    case "recruiter_regenerate_link":
      return state === "open" ? ok("open", "mint_token") : refuse("wrong_state");

    case "recruiter_clear_decision":
      if (!c.singleStage) return refuse("single_stage_only");
      return state === "held" || state === "shortlisted" || state === "rejected" ? ok("completed", "clear_decision") : refuse("wrong_state");

    case "recruiter_close_application":
      if (state === "completed" || state === "held" || state === "advanced" || state === "missed" || state === "cancelled") {
        return ok(state, "close_application", "cancel_other_sessions", "void_links", "cancel_calendar");
      }
      return refuse("wrong_state");
  }
}
