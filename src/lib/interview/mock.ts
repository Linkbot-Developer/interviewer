/** Scripted interviewer used when no text model is configured or the model wrote nothing usable. */

import type { Guide } from "@/lib/guide/schema";
import { INTERVIEWER_NAME, closingLine, coreLine, stepTail } from "./fixed-lines";
import { findFigure, planStep, roundAt, type Step } from "./plan";
import { wordCount, words } from "./read-answer";
import type { Action, Directive, InterviewState } from "./state";

type MockReply = { action: Action; text: string; patch: Partial<InterviewState> };

const STOP = new Set(
  "a an and are as at be but by can do does for from has have how i if in is it me my of on or our so that the their them there they this to us was we what when where which who why will with would you your about role job team work working company".split(" "),
);

const tokens = (s: string) => words(s.toLowerCase().replace(/[^a-z0-9\s]/g, " "));

/** Finds the job-description sentence that best matches the candidate's question. */
export function answerFromJobDescription(question: string, description: string): string | null {
  const terms = new Set(tokens(question).filter((w) => w.length > 2 && !STOP.has(w)));
  if (terms.size === 0) return null;
  let best: { score: number; sentence: string } | null = null;
  for (const raw of description.split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.replace(/^[-*•\s]+/, "").trim();
    if (sentence.length < 12) continue;
    const present = new Set(tokens(sentence));
    let score = 0;
    for (const t of terms) if (present.has(t) || present.has(`${t}s`) || (t.endsWith("s") && present.has(t.slice(0, -1)))) score += 1;
    if (score > 0 && (!best || score > best.score)) best = { score, sentence };
  }
  return best ? best.sentence.slice(0, 320) : null;
}

const jobDescriptionReply = (question: string, description: string) => {
  const found = answerFromJobDescription(question, description);
  return found
    ? `From the job description I was given: ${found}`
    : `The job description I was given doesn't cover that, so I won't guess. The recruitment team can follow up with you on it.`;
};

const ASK_FOR_EXAMPLE = `I'd like to understand that in more detail. Please give one specific example. What was the situation? What did you do yourself? What was the result?`;
const askAboutFigure = (figure: string) => `You mentioned ${figure}. How did you measure that, and which part of the result came from your own work?`;
const moveOn = (guide: Guide, index: number) => `Thank you. Let's move on to the next part: ${guide.rounds[index]!.title.toLowerCase()}.`;

const looksLikeQuestion = (s: string) => /\?/.test(s) || /^(what|how|who|when|where|why|is|are|do|does|can|could|will|would)\b/i.test(s.trim());
const saysNoMore = (s: string) => /^\s*(no|nope|none|nothing|not really|that'?s (all|it)|i'?m good|all good|no (more )?questions?)\b/i.test(s);

export function mockReply(input: {
  guide: Guide;
  state: InterviewState;
  directive: Directive | "kickoff";
  lastAnswer: string;
  candidateFirstName: string;
  agencyName: string;
  jobDescription: string;
  /** Defaults to the step planned as if there were plenty of time. */
  step?: Step;
}): MockReply {
  const { guide, state, directive } = input;
  const round = roundAt(guide, state.roundIndex);
  const step = input.step ?? planStep({ state, guide, directive, lastAnswer: input.lastAnswer, activeMs: state.roundStartedMs, lengthMinutes: 1_000_000, timeScale: 1 });
  const tail = stepTail(step);
  const withTail = (lead: string) => (tail ? `${lead} ${tail}` : lead);
  const probe = (text: string): MockReply => ({ action: "stay", text, patch: { followUps: state.followUps + 1 } });
  const bridgeTo = (index: number): MockReply => ({ action: "advance", text: `${moveOn(guide, index)} ${guide.rounds[index]!.questions[0]}`, patch: {} });

  if (directive === "kickoff") {
    const hello = `Hello ${input.candidateFirstName}, and thanks for joining. I'm ${INTERVIEWER_NAME}, an AI interviewer working with ${input.agencyName}. We'll go through ${guide.rounds.length} short parts.`;
    return { action: "stay", text: step.kind === "opening" ? withTail(hello) : `${hello} ${round.questions[0]}`, patch: { seedIndex: 1, followUps: 0 } };
  }
  if (directive.kind === "must_end") return { action: "end", text: closingLine(input.candidateFirstName, input.agencyName), patch: {} };
  if (step.kind === "core") return { action: "stay", text: coreLine(state, step.question), patch: { seedIndex: step.index + 1, followUps: 0 } };
  if (step.kind === "probe") {
    const figure = wordCount(input.lastAnswer) < 20 ? null : findFigure(input.lastAnswer);
    return probe(figure ? askAboutFigure(figure) : ASK_FOR_EXAMPLE);
  }
  if (step.kind === "answer") return { action: "stay", text: withTail(jobDescriptionReply(input.lastAnswer, input.jobDescription)), patch: {} };
  if (directive.kind === "must_advance") {
    if (step.kind === "bridge") return { action: "advance", text: withTail(moveOn(guide, directive.toIndex)), patch: {} };
    return bridgeTo(directive.toIndex);
  }

  const answer = input.lastAnswer;
  const count = wordCount(answer);

  if (round.type === "candidate_questions") {
    if (!saysNoMore(answer) && looksLikeQuestion(answer)) {
      return { action: "stay", text: `${jobDescriptionReply(answer, input.jobDescription)} What else would you like to know?`, patch: {} };
    }
    return directive.canAdvance || saysNoMore(answer) ? bridgeTo(state.roundIndex + 1) : { action: "stay", text: round.questions[1]!, patch: {} };
  }

  if (count <= 25 && /\?\s*$/.test(answer)) {
    const pending = round.questions[Math.max(0, state.seedIndex - 1) % round.questions.length]!;
    return { action: "stay", text: `${jobDescriptionReply(answer, input.jobDescription)} Coming back to my question: ${pending}`, patch: {} };
  }

  if (state.followUps < 1) {
    if (count < 20) return probe(ASK_FOR_EXAMPLE);
    const figure = findFigure(answer);
    if (figure) return probe(askAboutFigure(figure));
  }

  const planned = Math.min(round.questions.length, Math.max(1, Math.round(round.minutes / 2)));
  if (directive.canAdvance && state.seedIndex >= planned && state.roundIndex < guide.rounds.length - 1) return bridgeTo(state.roundIndex + 1);
  const nextSeed = round.questions[state.seedIndex % round.questions.length]!;
  return { action: "stay", text: `Thank you. ${nextSeed}`, patch: { seedIndex: state.seedIndex + 1, followUps: 0 } };
}
