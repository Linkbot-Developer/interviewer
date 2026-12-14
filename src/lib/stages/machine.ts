import type { StageDecision, StageEvent, StageKind, StageMode, StageState } from "./types";

// The stage state machine as a pure function: no database, no clock, no I/O. design-v1.md section 2 plus the extra
// events from reports/a3-critic.md section 2.1. The real writers (decide.ts and friends) run `transition` on the state
// they read and then write with conditional statements, so a stale read becomes a refusal, never a second write.

export type StageEffect =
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
  /** This is the last stage of the application. A combined (single-session) application is its own last stage. */
  isFinal: boolean;
  /** The application has exactly one stage (combined, or a one-stage plan). */
  singleStage: boolean;
  kind: StageKind;
  /** True for stage 0. For later stages: the previous stage was proceeded. */
  predecessorProceeded: boolean;
  /** The next live stage has started (or gone further). */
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
  /** Another session of the same application is started: a start is refused. */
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

export type TransitionResult = { next: StageState; effects: StageEffect[] } | { refused: true; reason: RefusalReason };

const refuse = (reason: RefusalReason): TransitionResult => ({ refused: true, reason });
const ok = (next: StageState, ...effects: StageEffect[]): TransitionResult => ({ next, effects: [...effects, "recompute_retention"] });

// A one-stage application keeps today's rules: an interview that ended by time limit or lost connection is decided as it always was.
const needsAck = (c: StageCtx) => c.interrupted && !c.acknowledged && !c.singleStage;

export function transition(state: StageState, event: StageEvent, c: StageCtx): TransitionResult {
  // A withdrawal erases the whole application from any state. The tombstone keeps the status.
  if (event === "candidate_withdraws") return { next: state, effects: ["erase_application"] };

  // A rejected or closed application accepts nothing else, except clearing the decision on a single-stage one (today's behaviour).
  if (c.applicationRejected || c.applicationClosed) {
    if (!(event === "recruiter_clear_decision" && c.singleStage && !c.applicationClosed)) return refuse("application_closed");
  }

  switch (event) {
    case "window_opens":
      if (state !== "planned") return refuse("wrong_state");
      return c.predecessorProceeded ? ok("open") : refuse("predecessor_not_proceeded");

    case "window_closes":
      // The window is a start window: a started session is not touched.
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
      // The executor creates the next stage only when no live row exists at that index: a new open row in gated mode,
      // a new planned row (carrying the cancelled row's window) in scheduled mode.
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
      // A shortlisted application has ended with an offer-stage outcome: it is changed by clearing the shortlist (one stage) or
      // not at all; rejecting it is an explicit refusal, not an opaque lost race.
      if (state === "rejected" || state === "cancelled" || state === "shortlisted") return refuse("wrong_state");
      if (!c.singleStage && !c.confirmed) return refuse("confirmation_required");
      if (needsAck(c)) return refuse("acknowledgement_required");
      // A reject ends the whole application, so it cancels every other session that has not finished (earlier ones too:
      // a scheduled application can have stage 0 still open when stage 2 is rejected).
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

// ---------- invariants (design-v1 section 3 as amended by design-v2 D6) ----------

export type SessionSnap = {
  stageIndex: number;
  state: StageState;
  decision: StageDecision | null;
  /** The row was cancelled (cancelled_at set). A cancelled row stays; a re-advance creates a new row at the same index. */
  cancelled: boolean;
  /** The answer of the link predicate: could a candidate start this session right now? */
  linkUsable: boolean;
  openAt: number | null;
  closeAt: number | null;
  /** The row still holds name, email, link, transcript, ratings, scores or a report. */
  holdsPii: boolean;
  activeCalendarEvents: number;
  purgeAfter: number | null;
};

export type ApplicationSnap = {
  mode: StageMode;
  /** Stages in the plan (1 for combined). */
  stageCount: number;
  status: "active" | "rejected" | "shortlisted" | "closed";
  closed: boolean;
  deleted: boolean;
  purgeAfter: number | null;
};

export type Snapshot = { app: ApplicationSnap; sessions: SessionSnap[]; now: number };

const LATER: StageState[] = ["open", "started", "completed", "advanced", "held", "rejected", "shortlisted"];
const DECISION_OF: Partial<Record<StageState, StageDecision>> = { advanced: "proceed", held: "hold", rejected: "reject", shortlisted: "shortlist" };

/** The application status the session states imply. */
export function derivedStatus(sessions: Pick<SessionSnap, "state">[], closed: boolean): ApplicationSnap["status"] {
  if (sessions.some((s) => s.state === "rejected")) return "rejected";
  if (sessions.some((s) => s.state === "shortlisted")) return "shortlisted";
  return closed ? "closed" : "active";
}

/** Returns the violated invariants (empty when the snapshot is sound). */
export function checkInvariants(snap: Snapshot): string[] {
  const v: string[] = [];
  const { app, sessions, now } = snap;
  const live = sessions.filter((s) => !s.cancelled);

  if (app.deleted) {
    // 7 (reworded in v2): no row holding personal data and no uncancelled calendar event; tombstone, decision and audit remain.
    for (const s of sessions) {
      if (s.holdsPii) v.push(`7: erased application, session ${s.stageIndex} still holds personal data`);
      if (s.activeCalendarEvents > 0) v.push(`7: erased application, session ${s.stageIndex} has an uncancelled calendar event`);
      if (s.linkUsable) v.push(`3: erased application, session ${s.stageIndex} has a usable link`);
      if (s.purgeAfter !== null) v.push(`9: erased application, session ${s.stageIndex} has a purge date`);
    }
    if (app.purgeAfter !== null) v.push("9: erased application has a purge date");
    return v;
  }

  // 1
  if (live.filter((s) => s.state === "started").length > 1) v.push("1: more than one started session");
  if (app.mode === "gated" && live.filter((s) => s.state === "open" || s.state === "started").length > 1) v.push("1: gated application with more than one open or started session");

  // 2
  if (app.status === "rejected") {
    for (const s of sessions) if (s.state === "planned" || s.state === "open" || s.state === "started") v.push(`2: rejected application, session ${s.stageIndex} is ${s.state}`);
    if (sessions.some((s) => s.activeCalendarEvents > 0)) v.push("2: rejected application has an uncancelled calendar event");
  }

  // 3
  for (const s of sessions) {
    if (!s.linkUsable) continue;
    if (s.cancelled || s.state !== "open") v.push(`3: session ${s.stageIndex} link usable in state ${s.state}${s.cancelled ? " (cancelled)" : ""}`);
    if (s.openAt !== null && now < s.openAt) v.push(`3: session ${s.stageIndex} link usable before open_at`);
    if (s.closeAt !== null && now >= s.closeAt) v.push(`3: session ${s.stageIndex} link usable after close_at`);
    if (app.status !== "active") v.push(`3: session ${s.stageIndex} link usable in a ${app.status} application`);
  }

  // 4
  for (const s of live) {
    if (s.stageIndex === 0 || !LATER.includes(s.state)) continue;
    const pred = live.find((p) => p.stageIndex === s.stageIndex - 1);
    if (app.status !== "rejected" && pred?.state !== "advanced") v.push(`4: session ${s.stageIndex} is ${s.state} but stage ${s.stageIndex - 1} is ${pred?.state ?? "missing"}`);
  }

  // 6: the decision matches the state, and proceed/shortlist match the stage's place in the plan.
  for (const s of sessions) {
    const expected = DECISION_OF[s.state] ?? null;
    if (expected !== null && s.decision !== expected) v.push(`6: session ${s.stageIndex} state ${s.state} but decision ${s.decision}`);
    if (expected === null && s.decision !== null && !s.cancelled && s.state !== "cancelled") v.push(`6: session ${s.stageIndex} state ${s.state} carries decision ${s.decision}`);
    const last = s.stageIndex === app.stageCount - 1;
    if (s.decision === "proceed" && last) v.push(`6: proceed on the final stage ${s.stageIndex}`);
    if (s.decision === "shortlist" && !last) v.push(`6: shortlist on non-final stage ${s.stageIndex}`);
  }

  // 8
  const liveIdx = live.map((s) => s.stageIndex);
  if (new Set(liveIdx).size !== liveIdx.length) v.push("8: two live sessions share a stage index");
  const all = [...new Set(sessions.map((s) => s.stageIndex))].sort((a, b) => a - b);
  if (all.some((n, i) => n !== i)) v.push(`8: stage indexes not contiguous from 0: ${all.join(",")}`);

  // 9
  for (const s of sessions) if (s.purgeAfter !== app.purgeAfter) v.push(`9: session ${s.stageIndex} purge_after differs from the application's`);

  // 10
  if (app.mode === "combined" && (sessions.length !== 1 || sessions[0]!.stageIndex !== 0)) v.push("10: combined application is not exactly one session at index 0");

  // status is a pure function of the session states
  const want = derivedStatus(sessions, app.closed);
  if (want !== app.status) v.push(`status: application says ${app.status}, session states imply ${want}`);
  return v;
}

/** Invariant 5, for one step: the decision fields change only on a recruiter event. */
export function checkStep(before: Snapshot, after: Snapshot, event: StageEvent): string[] {
  const recruiter = event.startsWith("recruiter_");
  if (recruiter || event === "candidate_withdraws") return [];
  const v: string[] = [];
  for (const b of before.sessions) {
    const a = after.sessions.find((s) => s.stageIndex === b.stageIndex && s.cancelled === b.cancelled);
    if (a && a.decision !== b.decision) v.push(`5: ${event} changed the decision of session ${b.stageIndex}`);
  }
  if (before.app.status !== after.app.status && !after.app.deleted) v.push(`5: ${event} changed the application status`);
  return v;
}
