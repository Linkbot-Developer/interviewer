import { isPlannedRound, maxProbes, questionPlan, type Guide, type PlannedQuestion, type Round } from "@/lib/guide/schema";
import { readAnswer } from "./read-answer";

// The server owns round progression. A model (or the scripted interviewer) may
// ask to stay, advance or end; these functions decide what actually happens.

export type InterviewState = {
  roundIndex: number;
  /** Active interview time (ms) at which the current round began. */
  roundStartedMs: number;
  /** Interviewer questions asked in the current round, follow-ups included. */
  askedInRound: number;
  /** Position in the current round's question list: how many of its questions have been asked or passed over. */
  seedIndex: number;
  /** Probes asked on the current core question. */
  followUps: number;
  /** Candidate questions about the role answered in the current round (capped). */
  sideAnswers?: number;
  /** Turns in a row that were spent on repeating a question or giving a moment, so that a bad microphone cannot hold the interview forever. */
  nudges?: number;
  /** Core questions the interview did not get to, for the reviewer. */
  skipped?: SkippedQuestion[];
  done: boolean;
  /** True once any reply came from the scripted fallback instead of the model. */
  degraded?: boolean;
  /** How many interviewer turns came from the scripted fallback. */
  fallbackTurns?: number;
};

export type SkippedQuestion = { roundId: string; question: string; mustAsk: boolean; reason: "short_on_time" | "total_time" };

/** "redirect": the candidate's answer did not touch the question, so the guide's question is asked again after the model's words. Only a probe may use it. */
export type Action = "stay" | "advance" | "end" | "redirect";

export type Directive =
  | { kind: "free"; canAdvance: boolean }
  | { kind: "must_advance"; reason: "round_time" | "question_cap" | "total_time" | "plan_complete"; toIndex: number }
  | { kind: "must_end" };

export const initialState = (): InterviewState => ({
  roundIndex: 0,
  roundStartedMs: 0,
  askedInRound: 0,
  seedIndex: 0,
  followUps: 0,
  done: false,
});

const roundAt = (guide: Guide, i: number): Round => guide.rounds[Math.min(Math.max(i, 0), guide.rounds.length - 1)]!;

const MINUTE = 60_000;
/** Must-ask questions are still asked after the round's or the interview's time is up, until the interview has run to this share of its length. */
export const MUST_ASK_OVERRUN = 1.25;
/** Candidate questions about the role that are answered in one round before the plan carries on regardless. */
export const MAX_SIDE_ANSWERS = 2;
/** Turns in a row spent repeating a question or giving a moment before the plan carries on. */
export const MAX_NUDGES = 2;

// --- the plan: what the interviewer does next in a scored round ------------------------------
// Core questions are the guide's own text, asked in order and never produced by a model. A model only
// writes the lead-in (opening, bridge, closing), a probe, or an answer about the role. Everything here is
// a pure function of the guide, the state, the clock and the candidate's last answer.

export type Step =
  /** The guide's question, word for word, after a fixed acknowledgement. No model. */
  | { kind: "core"; index: number; question: string; skipped: number[]; /** The question still open, offered to the model to ask again instead when the answer missed it entirely. Present only while a probe is left to spend. */ redirect?: string }
  /** One follow-up on what was just said; the model writes it. `scaffold`: the candidate did not know, so the follow-up lowers the bar instead of asking for detail. `question` is asked again if the model finds the answer did not address it. */
  | { kind: "probe"; question: string; flavor?: "scaffold" }
  /** The candidate did not hear the question or asked to hear it again: the model says one short line and `text` is repeated word for word. */
  | { kind: "repeat"; text: string; why: "unheard" | "asked" }
  /** The candidate asked for a moment: one short line from the model, no question. */
  | { kind: "hold" }
  /** The candidate said they want to stop: one kind line from the model that respects it and points to the stop control. No question, no persuasion. */
  | { kind: "stop" }
  /** The candidate asked about the role (or what the question meant): the model answers from the job description or restates simply, then `question` is repeated word for word. */
  | { kind: "answer"; question: string; clarify?: boolean }
  /** The model greets; `question` follows word for word. */
  | { kind: "opening"; question: string }
  /** The model bridges to the next round; `question` follows word for word. */
  | { kind: "bridge"; question: string }
  /** The model thanks; the approved closing statement follows. */
  | { kind: "closing" }
  /** Not a planned round: the model (or the scripted interviewer) works as it always did. */
  | { kind: "legacy" };

const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const PERCENT = /\b\d[\d,]*(?:\.\d+)?\s?(?:%|percent\b)/i;
const MEASURE = /\b\d[\d,]*(?:\.\d+)?\s?(?:%|(?:percent|x|ms|seconds?|minutes?|hours?|days?|weeks?|months?|years?|rows|users?|customers?|people|engineers?|k|million)\b)/i;
/** A number with a unit in an answer ("40%", "3 weeks"), worth one follow-up. */
export const findFigure = (answer: string): string | null => (PERCENT.exec(answer) ?? MEASURE.exec(answer))?.[0].trim() ?? null;
/** A short answer that ends in a question is the candidate asking something. */
export const isRoleQuestion = (answer: string) => wordCount(answer) <= 25 && /\?\s*$/.test(answer);
/** The probe rule: a thin answer (under 20 words) or one with a figure in it. */
export const wantsProbe = (answer: string) => wordCount(answer) < 20 || findFigure(answer) !== null;

/** The next question to ask, passing over core questions that are not must-ask when the time left cannot cover them and the must-ask ones after them. */
function selectNext(state: InterviewState, round: Round, plan: PlannedQuestion[], activeMs: number, lengthMinutes: number, timeScale: number): { index: number | null; skipped: number[] } {
  const remaining = Math.min(round.minutes * MINUTE * timeScale - (activeMs - state.roundStartedMs), lengthMinutes * MINUTE - activeMs);
  const skipped: number[] = [];
  for (let i = state.seedIndex; i < plan.length; i++) {
    const q = plan[i]!;
    if (q.mustAsk) return { index: i, skipped };
    const mustAfter = plan.slice(i + 1).filter((x) => x.mustAsk).reduce((sum, x) => sum + x.budgetSeconds * 1000 * timeScale, 0);
    if (remaining >= q.budgetSeconds * 1000 * timeScale + mustAfter) return { index: i, skipped };
    if (q.core) skipped.push(i);
  }
  return { index: null, skipped };
}

/** What to say again: the open question when the last line ended with it, otherwise the last line itself if it is short. */
function repeatText(open: string, lastInterviewer: string | undefined): string {
  const t = lastInterviewer?.trim();
  if (!t || t.endsWith(open)) return open;
  return wordCount(t) <= 45 ? t : open;
}

/** What happens in a planned round after the candidate's answer; null when the round's plan is finished. */
function chooseStep(state: InterviewState, round: Round, plan: PlannedQuestion[], activeMs: number, lengthMinutes: number, timeScale: number, lastAnswer: string | undefined, lastInterviewer?: string): Step | null {
  const timeUp = Math.min(round.minutes * MINUTE * timeScale - (activeMs - state.roundStartedMs), lengthMinutes * MINUTE - activeMs) <= 0;
  const open = plan[state.seedIndex - 1];
  if (!timeUp && lastAnswer !== undefined && open) {
    const kind = readAnswer(lastAnswer);
    const nudges = state.nudges ?? 0;
    if (kind === "stop" && nudges < MAX_NUDGES) return { kind: "stop" };
    if (kind === "pause" && nudges < MAX_NUDGES) return { kind: "hold" };
    if ((kind === "empty" || kind === "repeat") && nudges < MAX_NUDGES) return { kind: "repeat", text: repeatText(open.text, lastInterviewer), why: kind === "repeat" ? "asked" : "unheard" };
    // Did not understand it, or asked again and again to hear it: say it in other words instead.
    if (kind === "unclear" || kind === "repeat") return { kind: "answer", question: open.text, clarify: true };
    // Nothing to build a follow-up on: carry on with the plan (the answer is simply absent, which the reviewer sees in the transcript).
    if (kind === "empty" || kind === "pause" || kind === "stop") return nextCore(state, round, plan, activeMs, lengthMinutes, timeScale);
    if (kind === "dont_know") {
      if (state.followUps < maxProbes(round)) return { kind: "probe", question: open.text, flavor: "scaffold" };
      return nextCore(state, round, plan, activeMs, lengthMinutes, timeScale);
    }
    if (isRoleQuestion(lastAnswer) && (state.sideAnswers ?? 0) < MAX_SIDE_ANSWERS) return { kind: "answer", question: open.text };
    if (state.followUps < maxProbes(round) && wantsProbe(lastAnswer)) return { kind: "probe", question: open.text };
    // A full answer gets no follow-up by rule, so the model's only way to say "that did not touch the question" is to ask it again. It costs the probe.
    const next = nextCore(state, round, plan, activeMs, lengthMinutes, timeScale);
    return next && next.kind === "core" && state.followUps < maxProbes(round) ? { ...next, redirect: open.text } : next;
  }
  return nextCore(state, round, plan, activeMs, lengthMinutes, timeScale);
}

function nextCore(state: InterviewState, round: Round, plan: PlannedQuestion[], activeMs: number, lengthMinutes: number, timeScale: number): Step | null {
  const next = selectNext(state, round, plan, activeMs, lengthMinutes, timeScale);
  return next.index === null ? null : { kind: "core", index: next.index, question: plan[next.index]!.text, skipped: next.skipped };
}

export function planStep(input: {
  state: InterviewState;
  guide: Guide;
  directive: Directive | "kickoff";
  lastAnswer: string;
  /** The interviewer's last line, so that "say that again" repeats what was actually said. */
  lastInterviewer?: string;
  activeMs: number;
  lengthMinutes: number;
  timeScale: number;
}): Step {
  const { state, guide, directive } = input;
  if (directive === "kickoff") {
    const first = roundAt(guide, state.roundIndex);
    return isPlannedRound(first) ? { kind: "opening", question: questionPlan(first)[0]!.text } : { kind: "legacy" };
  }
  if (directive.kind === "must_end") return { kind: "closing" };
  if (directive.kind === "must_advance") {
    const next = guide.rounds[directive.toIndex]!;
    return isPlannedRound(next) ? { kind: "bridge", question: questionPlan(next)[0]!.text } : { kind: "legacy" };
  }
  const round = roundAt(guide, state.roundIndex);
  if (!isPlannedRound(round)) return { kind: "legacy" };
  return chooseStep(state, round, questionPlan(round), input.activeMs, input.lengthMinutes, input.timeScale, input.lastAnswer, input.lastInterviewer) ?? { kind: "legacy" };
}

/** Core questions left unasked when a round is closed early, for the reviewer. Optional (non-core) questions are not recorded. */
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

/** Decides what the interviewer is allowed to do after the candidate's latest answer. */
/** `timeScale` stretches each round's budget for a candidate with extra time; `lengthMinutes` is already their full allowance. */
/** `lastAnswer` feeds the probe rule in planned rounds; without it no probe is wanted. */
export function decideDirective(state: InterviewState, guide: Guide, activeMs: number, lengthMinutes: number, timeScale = 1, lastAnswer?: string): Directive {
  const lastIndex = guide.rounds.length - 1;
  const round = roundAt(guide, state.roundIndex);

  if (state.roundIndex >= lastIndex) {
    // Wrap-up: once the candidate has replied to the closing question, end.
    return state.askedInRound >= 1 ? { kind: "must_end" } : { kind: "free", canAdvance: false };
  }
  const plan = isPlannedRound(round) ? questionPlan(round) : null;
  // A must-ask question still to come keeps the round open past its time, until the interview has overrun by MUST_ASK_OVERRUN.
  const mustAskOpen = plan !== null && plan.slice(state.seedIndex).some((q) => q.mustAsk) && activeMs < lengthMinutes * MINUTE * MUST_ASK_OVERRUN;
  if (activeMs >= lengthMinutes * MINUTE && !mustAskOpen) {
    return { kind: "must_advance", reason: "total_time", toIndex: lastIndex };
  }
  if (activeMs - state.roundStartedMs >= round.minutes * MINUTE * timeScale && !mustAskOpen) {
    return { kind: "must_advance", reason: "round_time", toIndex: state.roundIndex + 1 };
  }
  if (plan) {
    // Safety cap: every planned question, its probes and the capped side answers, plus one.
    if (state.askedInRound >= plan.length * (1 + maxProbes(round)) + MAX_SIDE_ANSWERS + 1) {
      return { kind: "must_advance", reason: "question_cap", toIndex: state.roundIndex + 1 };
    }
    // The model never decides to leave a planned round: it ends when the plan has nothing left to ask.
    return chooseStep(state, round, plan, activeMs, lengthMinutes, timeScale, lastAnswer)
      ? { kind: "free", canAdvance: false }
      : { kind: "must_advance", reason: "plan_complete", toIndex: state.roundIndex + 1 };
  }
  if (state.askedInRound >= round.questions.length + 2) {
    return { kind: "must_advance", reason: "question_cap", toIndex: state.roundIndex + 1 };
  }
  // Goal-based advance needs at least one answered question (two in longer rounds).
  const minimum = round.minutes <= 2 || round.type === "candidate_questions" ? 1 : 2;
  return { kind: "free", canAdvance: state.askedInRound >= minimum };
}

/** Applies the requested action under the directive and returns the next state. */
export function applyAction(
  state: InterviewState,
  directive: Directive,
  requested: Action,
  activeMs: number,
  /** Given by the engine, which has the guide and the step it took. Without it the round advances as it did before planned rounds. */
  plan?: { guide: Guide; step: Step },
): { state: InterviewState; applied: Action } {
  if (directive.kind === "must_end") {
    return { state: { ...state, done: true }, applied: "end" };
  }
  const enter = (index: number): InterviewState => ({
    ...state,
    roundIndex: index,
    roundStartedMs: activeMs,
    askedInRound: 1, // the bridging reply asks the first question of the new round
    seedIndex: 1,
    followUps: 0,
    sideAnswers: 0,
    nudges: 0,
  });
  // Any turn that is not a repeat or a moment's wait settles the count.
  const settled = (s: InterviewState): InterviewState => (s.nudges ? { ...s, nudges: 0 } : s);
  if (directive.kind === "must_advance") {
    const left = plan ? skippedAtClose(state, plan.guide, directive) : [];
    return { state: { ...enter(directive.toIndex), ...(left.length ? { skipped: [...(state.skipped ?? []), ...left] } : {}) }, applied: "advance" };
  }
  const step = plan?.step;
  if (step?.kind === "core" && requested === "redirect" && step.redirect) {
    return { state: settled({ ...state, askedInRound: state.askedInRound + 1, followUps: state.followUps + 1 }), applied: "stay" };
  }
  if (plan && step?.kind === "core") {
    const round = roundAt(plan.guide, state.roundIndex);
    const questions = questionPlan(round);
    const passed = step.skipped.map((i): SkippedQuestion => ({ roundId: round.id, question: questions[i]!.text, mustAsk: questions[i]!.mustAsk, reason: "short_on_time" }));
    const skipped = passed.length ? [...(state.skipped ?? []), ...passed] : state.skipped;
    return { state: settled({ ...state, askedInRound: state.askedInRound + 1, seedIndex: step.index + 1, followUps: 0, ...(skipped ? { skipped } : {}) }), applied: "stay" };
  }
  // Repeating a line or giving a moment asks nothing new: the question count that caps a round is left alone.
  if (step?.kind === "repeat" || step?.kind === "hold" || step?.kind === "stop") return { state: { ...state, nudges: (state.nudges ?? 0) + 1 }, applied: "stay" };
  // A probe that found the answer off the question asks the guide's question again; it still uses up the probe so it cannot repeat.
  if (step?.kind === "probe") return { state: settled({ ...state, askedInRound: state.askedInRound + 1, followUps: state.followUps + 1 }), applied: "stay" };
  if (step?.kind === "answer") return { state: settled({ ...state, askedInRound: state.askedInRound + 1, sideAnswers: step.clarify ? state.sideAnswers : (state.sideAnswers ?? 0) + 1 }), applied: "stay" };
  if (requested === "advance" && directive.canAdvance) {
    return { state: enter(state.roundIndex + 1), applied: "advance" };
  }
  // "end" is only honoured through must_end; anything else continues the round.
  return { state: settled({ ...state, askedInRound: state.askedInRound + 1 }), applied: "stay" };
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
    totalMs: lengthMinutes * 60_000,
    done: state.done,
  };
}

// --- control tag parsing -----------------------------------------------------

const TAG = /^\s*\[\[(stay|advance|end|redirect)\]\]\s*/i;

/**
 * Strips the leading [[stay|advance|end]] tag from a streamed reply.
 * Feed deltas to push(); it returns the text that is safe to show so far.
 */
export function createTagParser() {
  let buffer = "";
  let resolved = false;
  let action: Action = "stay";
  return {
    push(delta: string): string {
      if (resolved) return delta;
      buffer += delta;
      const match = TAG.exec(buffer);
      if (match) {
        resolved = true;
        action = match[1]!.toLowerCase() as Action;
        return buffer.slice(match[0].length);
      }
      // Hold back while the text could still be the start of a tag.
      const trimmed = buffer.trimStart();
      if (trimmed === "" || /^\[(\[[a-z]{0,8}\]?)?$/i.test(trimmed)) return "";
      resolved = true;
      return buffer;
    },
    /** Call at end of stream; returns any text still held back. */
    flush(): string {
      if (resolved) return "";
      resolved = true;
      return buffer;
    },
    get action() {
      return action;
    },
  };
}
