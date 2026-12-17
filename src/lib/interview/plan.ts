import { isPlannedRound, maxProbes, questionPlan, type Guide, type PlannedQuestion, type Round } from "@/lib/guide/schema";
import { readAnswer, wordCount } from "./read-answer";
import type { Directive, InterviewState } from "./state";

export type Step =
  /** The guide's question, word for word, after a fixed acknowledgement. `redirect` is the open question, present only while a probe is left to spend. */
  | { kind: "core"; index: number; question: string; skipped: number[]; redirect?: string }
  /** One follow-up the model writes. `scaffold` lowers the bar instead of asking for detail. */
  | { kind: "probe"; question: string; flavor?: "scaffold" }
  /** The model says one short line, then `text` is repeated word for word. */
  | { kind: "repeat"; text: string; why: "unheard" | "asked" }
  /** One short line from the model, no question. */
  | { kind: "hold" }
  /** One line from the model that respects the wish to stop and points to the stop control. */
  | { kind: "stop" }
  /** The model answers about the role or restates the question simply, then `question` is repeated word for word. */
  | { kind: "answer"; question: string; clarify?: boolean }
  | { kind: "opening"; question: string }
  | { kind: "bridge"; question: string }
  | { kind: "closing" }
  /** Not a planned round: the model or the scripted interviewer runs the round freely. */
  | { kind: "legacy" };

type RoundClock = { state: InterviewState; round: Round; plan: PlannedQuestion[]; activeMs: number; lengthMinutes: number; timeScale: number };

export const MINUTE = 60_000;
/** Candidate questions about the role that are answered in one round before the plan carries on regardless. */
export const MAX_SIDE_ANSWERS = 2;
/** Turns in a row spent repeating a question or giving a moment before the plan carries on. */
export const MAX_NUDGES = 2;

export const roundAt = (guide: Guide, i: number): Round => guide.rounds[Math.min(Math.max(i, 0), guide.rounds.length - 1)]!;

const PERCENT = /\b\d[\d,]*(?:\.\d+)?\s?(?:%|percent\b)/i;
const MEASURE = /\b\d[\d,]*(?:\.\d+)?\s?(?:%|(?:percent|x|ms|seconds?|minutes?|hours?|days?|weeks?|months?|years?|rows|users?|customers?|people|engineers?|k|million)\b)/i;
/** A number with a unit in an answer ("40%", "3 weeks"). */
export const findFigure = (answer: string): string | null => (PERCENT.exec(answer) ?? MEASURE.exec(answer))?.[0].trim() ?? null;
const isRoleQuestion = (answer: string) => wordCount(answer) <= 25 && /\?\s*$/.test(answer);
const wantsProbe = (answer: string) => wordCount(answer) < 20 || findFigure(answer) !== null;

const timeLeft = ({ state, round, activeMs, lengthMinutes, timeScale }: RoundClock) =>
  Math.min(round.minutes * MINUTE * timeScale - (activeMs - state.roundStartedMs), lengthMinutes * MINUTE - activeMs);

/** The next question to ask, passing over core questions that are not must-ask when the time left cannot cover them and the must-ask ones after them. */
function selectNext(clock: RoundClock): { index: number | null; skipped: number[] } {
  const { state, plan, timeScale } = clock;
  const remaining = timeLeft(clock);
  const mustAfter = plan.slice(state.seedIndex).filter((x) => x.mustAsk).reduce((sum, x) => sum + x.budgetSeconds * 1000 * timeScale, 0);
  const skipped: number[] = [];
  for (let i = state.seedIndex; i < plan.length; i++) {
    const q = plan[i]!;
    if (q.mustAsk) return { index: i, skipped };
    if (remaining >= q.budgetSeconds * 1000 * timeScale + mustAfter) return { index: i, skipped };
    if (q.core) skipped.push(i);
  }
  return { index: null, skipped };
}

function nextCore(clock: RoundClock): Step | null {
  const next = selectNext(clock);
  return next.index === null ? null : { kind: "core", index: next.index, question: clock.plan[next.index]!.text, skipped: next.skipped };
}

/** What to say again: the open question when the last line ended with it, otherwise the last line itself if it is short. */
function repeatText(open: string, lastInterviewer: string | undefined): string {
  const t = lastInterviewer?.trim();
  if (!t || t.endsWith(open)) return open;
  return wordCount(t) <= 45 ? t : open;
}

/** What happens in a planned round after the candidate's answer; null when the round's plan is finished. */
export function chooseStep(clock: RoundClock, lastAnswer: string | undefined, lastInterviewer?: string): Step | null {
  const { state, round, plan } = clock;
  const open = plan[state.seedIndex - 1];
  if (timeLeft(clock) <= 0 || lastAnswer === undefined || !open) return nextCore(clock);
  const kind = readAnswer(lastAnswer);
  const nudgeLeft = (state.nudges ?? 0) < MAX_NUDGES;
  const probeLeft = state.followUps < maxProbes(round);
  if (kind === "stop" && nudgeLeft) return { kind: "stop" };
  if (kind === "pause" && nudgeLeft) return { kind: "hold" };
  if ((kind === "empty" || kind === "repeat") && nudgeLeft) return { kind: "repeat", text: repeatText(open.text, lastInterviewer), why: kind === "repeat" ? "asked" : "unheard" };
  if (kind === "unclear" || kind === "repeat") return { kind: "answer", question: open.text, clarify: true };
  if (kind === "empty" || kind === "pause" || kind === "stop") return nextCore(clock);
  if (kind === "dont_know") return probeLeft ? { kind: "probe", question: open.text, flavor: "scaffold" } : nextCore(clock);
  if (isRoleQuestion(lastAnswer) && (state.sideAnswers ?? 0) < MAX_SIDE_ANSWERS) return { kind: "answer", question: open.text };
  if (probeLeft && wantsProbe(lastAnswer)) return { kind: "probe", question: open.text };
  const next = nextCore(clock);
  return next && next.kind === "core" && probeLeft ? { ...next, redirect: open.text } : next;
}

/** What the interviewer does next, given the directive for this turn. */
export function planStep(input: {
  state: InterviewState;
  guide: Guide;
  directive: Directive | "kickoff";
  lastAnswer: string;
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
  const clock = { state, round, plan: questionPlan(round), activeMs: input.activeMs, lengthMinutes: input.lengthMinutes, timeScale: input.timeScale };
  return chooseStep(clock, input.lastAnswer, input.lastInterviewer) ?? { kind: "legacy" };
}
