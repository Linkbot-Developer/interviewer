import type { ApplicationStatus, StageDecision, StageEvent, StageMode, StageState } from "./types";

// The stage invariants, checked against an in-memory snapshot of one application and its sessions.

export type SessionSnap = {
  stageIndex: number;
  state: StageState;
  decision: StageDecision | null;
  /** The row was cancelled (cancelled_at set). */
  cancelled: boolean;
  /** Could a candidate start this session right now? */
  linkUsable: boolean;
  openAt: number | null;
  closeAt: number | null;
  /** The row still holds name, email, link, transcript, ratings, scores or a report. */
  holdsPii: boolean;
  activeCalendarEvents: number;
  purgeAfter: number | null;
};

type ApplicationSnap = {
  mode: StageMode;
  /** Stages in the plan (1 for combined). */
  stageCount: number;
  status: ApplicationStatus;
  closed: boolean;
  deleted: boolean;
  purgeAfter: number | null;
};

export type Snapshot = { app: ApplicationSnap; sessions: SessionSnap[]; now: number };

const LATER: StageState[] = ["open", "started", "completed", "advanced", "held", "rejected", "shortlisted"];
const DECISION_OF: Partial<Record<StageState, StageDecision>> = { advanced: "proceed", held: "hold", rejected: "reject", shortlisted: "shortlist" };

/** The application status the session states imply. */
export function derivedStatus(sessions: Pick<SessionSnap, "state">[], closed: boolean): ApplicationStatus {
  if (sessions.some((s) => s.state === "rejected")) return "rejected";
  if (sessions.some((s) => s.state === "shortlisted")) return "shortlisted";
  return closed ? "closed" : "active";
}

function erasedViolations({ app, sessions }: Snapshot): string[] {
  const v: string[] = [];
  for (const s of sessions) {
    if (s.holdsPii) v.push(`7: erased application, session ${s.stageIndex} still holds personal data`);
    if (s.activeCalendarEvents > 0) v.push(`7: erased application, session ${s.stageIndex} has an uncancelled calendar event`);
    if (s.linkUsable) v.push(`3: erased application, session ${s.stageIndex} has a usable link`);
    if (s.purgeAfter !== null) v.push(`9: erased application, session ${s.stageIndex} has a purge date`);
  }
  if (app.purgeAfter !== null) v.push("9: erased application has a purge date");
  return v;
}

/** Returns the violated invariants (empty when the snapshot is sound). */
export function checkInvariants(snap: Snapshot): string[] {
  const { app, sessions, now } = snap;
  if (app.deleted) return erasedViolations(snap);
  const v: string[] = [];
  const live = sessions.filter((s) => !s.cancelled);

  if (live.filter((s) => s.state === "started").length > 1) v.push("1: more than one started session");
  if (app.mode === "gated" && live.filter((s) => s.state === "open" || s.state === "started").length > 1) v.push("1: gated application with more than one open or started session");

  if (app.status === "rejected") {
    for (const s of sessions) if (s.state === "planned" || s.state === "open" || s.state === "started") v.push(`2: rejected application, session ${s.stageIndex} is ${s.state}`);
    if (sessions.some((s) => s.activeCalendarEvents > 0)) v.push("2: rejected application has an uncancelled calendar event");
  }

  for (const s of sessions) {
    if (!s.linkUsable) continue;
    if (s.cancelled || s.state !== "open") v.push(`3: session ${s.stageIndex} link usable in state ${s.state}${s.cancelled ? " (cancelled)" : ""}`);
    if (s.openAt !== null && now < s.openAt) v.push(`3: session ${s.stageIndex} link usable before open_at`);
    if (s.closeAt !== null && now >= s.closeAt) v.push(`3: session ${s.stageIndex} link usable after close_at`);
    if (app.status !== "active") v.push(`3: session ${s.stageIndex} link usable in a ${app.status} application`);
  }

  for (const s of live) {
    if (s.stageIndex === 0 || !LATER.includes(s.state)) continue;
    const pred = live.find((p) => p.stageIndex === s.stageIndex - 1);
    if (app.status !== "rejected" && pred?.state !== "advanced") v.push(`4: session ${s.stageIndex} is ${s.state} but stage ${s.stageIndex - 1} is ${pred?.state ?? "missing"}`);
  }

  for (const s of sessions) {
    const expected = DECISION_OF[s.state] ?? null;
    if (expected !== null && s.decision !== expected) v.push(`6: session ${s.stageIndex} state ${s.state} but decision ${s.decision}`);
    if (expected === null && s.decision !== null && !s.cancelled && s.state !== "cancelled") v.push(`6: session ${s.stageIndex} state ${s.state} carries decision ${s.decision}`);
    const last = s.stageIndex === app.stageCount - 1;
    if (s.decision === "proceed" && last) v.push(`6: proceed on the final stage ${s.stageIndex}`);
    if (s.decision === "shortlist" && !last) v.push(`6: shortlist on non-final stage ${s.stageIndex}`);
  }

  const liveIdx = live.map((s) => s.stageIndex);
  if (new Set(liveIdx).size !== liveIdx.length) v.push("8: two live sessions share a stage index");
  const all = [...new Set(sessions.map((s) => s.stageIndex))].sort((a, b) => a - b);
  if (all.some((n, i) => n !== i)) v.push(`8: stage indexes not contiguous from 0: ${all.join(",")}`);

  for (const s of sessions) if (s.purgeAfter !== app.purgeAfter) v.push(`9: session ${s.stageIndex} purge_after differs from the application's`);

  if (app.mode === "combined" && (sessions.length !== 1 || sessions[0]!.stageIndex !== 0)) v.push("10: combined application is not exactly one session at index 0");

  const want = derivedStatus(sessions, app.closed);
  if (want !== app.status) v.push(`status: application says ${app.status}, session states imply ${want}`);
  return v;
}

/** Invariant 5 for one step: the decision fields change only on a recruiter event. */
export function checkStep(before: Snapshot, after: Snapshot, event: StageEvent): string[] {
  if (event.startsWith("recruiter_") || event === "candidate_withdraws") return [];
  const v: string[] = [];
  for (const b of before.sessions) {
    const a = after.sessions.find((s) => s.stageIndex === b.stageIndex && s.cancelled === b.cancelled);
    if (a && a.decision !== b.decision) v.push(`5: ${event} changed the decision of session ${b.stageIndex}`);
  }
  if (before.app.status !== after.app.status && !after.app.deleted) v.push(`5: ${event} changed the application status`);
  return v;
}
