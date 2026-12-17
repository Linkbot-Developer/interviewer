import { isPlannedRound, maxProbes, questionPlan, type Guide, type Round } from "@/lib/guide/schema";
import { MAX_SIDE_ANSWERS, MINUTE, chooseStep, roundAt, type Step } from "./plan";

export type InterviewState = {
  roundIndex: number;
  /** Active interview time (ms) at which the current round began. */
  roundStartedMs: number;
  /** Interviewer questions asked in the current round, follow-ups included. */
  askedInRound: number;
  /** How many of the current round's planned questions have been asked or passed over. */
  seedIndex: number;
  /** Probes asked on the current core question. */
  followUps: number;
  /** Candidate questions about the role answered in the current round. */
  sideAnswers?: number;
  /** Turns in a row spent repeating a question or giving a moment. */
  nudges?: number;
  /** Core questions the interview did not get to. */
  skipped?: SkippedQuestion[];
  done: boolean;
  /** True once any reply came from the scripted fallback instead of the model. */
  degraded?: boolean;
  /** How many interviewer turns came from the scripted fallback. */
  fallbackTurns?: number;
};

export type SkippedQuestion = { roundId: string; question: string; mustAsk: boolean; reason: "short_on_time" | "total_time" };

/** "redirect" asks the guide's question again after the model's words. */
export type Action = "stay" | "advance" | "end" | "redirect";

type AdvanceReason = "round_time" | "question_cap" | "total_time" | "plan_complete";

export type Directive =
  | { kind: "free"; canAdvance: boolean }
  | { kind: "must_advance"; reason: AdvanceReason; toIndex: number }
  | { kind: "must_end" };

export const initialState = (): InterviewState => ({
  roundIndex: 0,
  roundStartedMs: 0,
  askedInRound: 0,
  seedIndex: 0,
  followUps: 0,
  done: false,
});

/** Must-ask questions are still asked after the round's or the interview's time is up, until the interview has run to this share of its length. */
export const MUST_ASK_OVERRUN = 1.25;

/** Core questions left unasked when a round is closed early. */
function skippedAtClose(state: InterviewState, guide: Guide, directive: Extract<Directive, { kind: "must_advance" }>): SkippedQuestion[] {
  const reason = directive.reason === "total_time" ? "total_time" : "short_on_time";
  const out: SkippedQuestion[] = [];
  const from = (round: Round, start: number) => {
    if (!isPlannedRound(round)) return;
    questionPlan(round).slice(start).forEach((q) => q.core && out.push({ roundId: round.id, question: q.text, mustAsk: q.mustAsk, reason }));
  };
  from(roundAt(guide, state.roundIndex), state.seedIndex);
  if (directive.reason === "total_time") for (let i = state.roundIndex + 1; i < directive.toIndex; i++) from(guide.rounds[i]!, 0);
  return out;
}

/**
 * Decides what the interviewer is allowed to do after the candidate's latest answer.
 * `lengthMinutes` is the candidate's full allowance and `timeScale` stretches each round's budget.
 */
export function decideDirective(state: InterviewState, guide: Guide, activeMs: number, lengthMinutes: number, timeScale = 1, lastAnswer?: string): Directive {
  const lastIndex = guide.rounds.length - 1;
  const round = roundAt(guide, state.roundIndex);
  const advance = (reason: AdvanceReason): Directive => ({ kind: "must_advance", reason, toIndex: state.roundIndex + 1 });

  if (state.roundIndex >= lastIndex) {
    return state.askedInRound >= 1 ? { kind: "must_end" } : { kind: "free", canAdvance: false };
  }
  const plan = isPlannedRound(round) ? questionPlan(round) : null;
  const mustAskOpen = plan !== null && plan.slice(state.seedIndex).some((q) => q.mustAsk) && activeMs < lengthMinutes * MINUTE * MUST_ASK_OVERRUN;
  if (activeMs >= lengthMinutes * MINUTE && !mustAskOpen) {
    return { kind: "must_advance", reason: "total_time", toIndex: lastIndex };
  }
  if (activeMs - state.roundStartedMs >= round.minutes * MINUTE * timeScale && !mustAskOpen) return advance("round_time");
  if (plan) {
    if (state.askedInRound >= plan.length * (1 + maxProbes(round)) + MAX_SIDE_ANSWERS + 1) return advance("question_cap");
    return chooseStep({ state, round, plan, activeMs, lengthMinutes, timeScale }, lastAnswer) ? { kind: "free", canAdvance: false } : advance("plan_complete");
  }
  if (state.askedInRound >= round.questions.length + 2) return advance("question_cap");
  const minimum = round.minutes <= 2 || round.type === "candidate_questions" ? 1 : 2;
  return { kind: "free", canAdvance: state.askedInRound >= minimum };
}

/** Applies the requested action under the directive and returns the next state. */
export function applyAction(
  state: InterviewState,
  directive: Directive,
  requested: Action,
  activeMs: number,
  plan?: { guide: Guide; step: Step },
): { state: InterviewState; applied: Action } {
  if (directive.kind === "must_end") {
    return { state: { ...state, done: true }, applied: "end" };
  }
  const enter = (index: number): InterviewState => ({
    ...state,
    roundIndex: index,
    roundStartedMs: activeMs,
    askedInRound: 1,
    seedIndex: 1,
    followUps: 0,
    sideAnswers: 0,
    nudges: 0,
  });
  const ask = (patch: Partial<InterviewState> = {}) => {
    const next = { ...state, askedInRound: state.askedInRound + 1, ...patch };
    return { state: next.nudges ? { ...next, nudges: 0 } : next, applied: "stay" as const };
  };
  if (directive.kind === "must_advance") {
    const left = plan ? skippedAtClose(state, plan.guide, directive) : [];
    return { state: { ...enter(directive.toIndex), ...(left.length ? { skipped: [...(state.skipped ?? []), ...left] } : {}) }, applied: "advance" };
  }
  const step = plan?.step;
  if (step?.kind === "core" && requested === "redirect" && step.redirect) return ask({ followUps: state.followUps + 1 });
  if (plan && step?.kind === "core") {
    const round = roundAt(plan.guide, state.roundIndex);
    const questions = questionPlan(round);
    const passed = step.skipped.map((i): SkippedQuestion => ({ roundId: round.id, question: questions[i]!.text, mustAsk: questions[i]!.mustAsk, reason: "short_on_time" }));
    const skipped = passed.length ? [...(state.skipped ?? []), ...passed] : state.skipped;
    return ask({ seedIndex: step.index + 1, followUps: 0, ...(skipped ? { skipped } : {}) });
  }
  if (step?.kind === "repeat" || step?.kind === "hold" || step?.kind === "stop") return { state: { ...state, nudges: (state.nudges ?? 0) + 1 }, applied: "stay" };
  if (step?.kind === "probe") return ask({ followUps: state.followUps + 1 });
  if (step?.kind === "answer") return ask({ sideAnswers: step.clarify ? state.sideAnswers : (state.sideAnswers ?? 0) + 1 });
  if (requested === "advance" && directive.canAdvance) {
    return { state: enter(state.roundIndex + 1), applied: "advance" };
  }
  return ask();
}

export type PublicState = {
  roundIndex: number;
  rounds: { title: string; type: Round["type"] }[];
  elapsedMs: number;
  totalMs: number;
  done: boolean;
};

export function publicState(state: InterviewState, guide: Guide, activeMs: number, lengthMinutes: number): PublicState {
  return {
    roundIndex: Math.min(state.roundIndex, guide.rounds.length - 1),
    rounds: guide.rounds.map((r) => ({ title: r.title, type: r.type })),
    elapsedMs: activeMs,
    totalMs: lengthMinutes * MINUTE,
    done: state.done,
  };
}
