import type { Guide } from "@/lib/guide/schema";
import { findFigure, planStep, type Action, type Directive, type InterviewState, type Step } from "./state";
import { INTERVIEWER_NAME, closingLine, coreLine, stepTail } from "./prompt";

// Scripted interviewer used when no text model is configured or a model call
// fails. It follows the same rules as the model: one question at a time,
// a follow-up for thin or notable answers, job-description-only answers.

export type MockReply = { action: Action; text: string; patch: Partial<InterviewState> };

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);
const wordsIn = (s: string) => words(s).length;
const STOP = new Set(
  "a an and are as at be but by can do does for from has have how i if in is it me my of on or our so that the their them there they this to us was we what when where which who why will with would you your about role job team work working company".split(" "),
);

/** Finds the job-description sentence that best matches the candidate's question. */
export function answerFromJobDescription(question: string, description: string): string | null {
  const terms = new Set(words(question.toLowerCase().replace(/[^a-z0-9\s]/g, " ")).filter((w) => w.length > 2 && !STOP.has(w)));
  if (terms.size === 0) return null;
  let best: { score: number; sentence: string } | null = null;
  for (const raw of description.split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.replace(/^[-*•\s]+/, "").trim();
    if (sentence.length < 12) continue;
    const tokens = new Set(words(sentence.toLowerCase().replace(/[^a-z0-9\s]/g, " ")));
    let score = 0;
    for (const t of terms) if (tokens.has(t) || tokens.has(`${t}s`) || (t.endsWith("s") && tokens.has(t.slice(0, -1)))) score += 1;
    if (score > 0 && (!best || score > best.score)) best = { score, sentence };
  }
  return best ? best.sentence.slice(0, 320) : null;
}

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
  /** The step the engine took. Without it the scripted interviewer works it out as if there were plenty of time. */
  step?: Step;
}): MockReply {
  const { guide, state, directive } = input;
  const round = guide.rounds[Math.min(state.roundIndex, guide.rounds.length - 1)]!;
  const step = input.step ?? planStep({ state, guide, directive, lastAnswer: input.lastAnswer, activeMs: state.roundStartedMs, lengthMinutes: 1_000_000, timeScale: 1 });
  const tail = stepTail(step);
  const withTail = (lead: string) => (tail ? `${lead} ${tail}` : lead);

  if (directive === "kickoff") {
    const hello = `Hello ${input.candidateFirstName}, and thanks for joining. I'm ${INTERVIEWER_NAME}, an AI interviewer working with ${input.agencyName}. We'll go through ${guide.rounds.length} short parts.`;
    return { action: "stay", text: step.kind === "opening" ? withTail(hello) : `${hello} ${round.questions[0]}`, patch: { seedIndex: 1, followUps: 0 } };
  }

  if (directive.kind === "must_end") {
    return { action: "end", text: closingLine(input.candidateFirstName, input.agencyName), patch: {} };
  }

  if (step.kind === "core") {
    return { action: "stay", text: coreLine(state, step.question), patch: { seedIndex: step.index + 1, followUps: 0 } };
  }
  if (step.kind === "probe") {
    const figure = wordsIn(input.lastAnswer) < 20 ? null : findFigure(input.lastAnswer);
    return {
      action: "stay",
      text: figure
        ? `You mentioned ${figure}. How did you measure that, and which part of the result came from your own work?`
        : `I'd like to understand that in more detail. Please give one specific example. What was the situation? What did you do yourself? What was the result?`,
      patch: { followUps: state.followUps + 1 },
    };
  }
  if (step.kind === "answer") {
    const found = answerFromJobDescription(input.lastAnswer, input.jobDescription);
    const reply = found
      ? `From the job description I was given: ${found}`
      : `The job description I was given doesn't cover that, so I won't guess. The recruitment team can follow up with you on it.`;
    return { action: "stay", text: withTail(reply), patch: {} };
  }
  if (step.kind === "bridge" && directive.kind === "must_advance") {
    return { action: "advance", text: withTail(`Thank you. Let's move on to the next part: ${guide.rounds[directive.toIndex]!.title.toLowerCase()}.`), patch: {} };
  }

  const bridgeTo = (index: number): MockReply => {
    const next = guide.rounds[index]!;
    return { action: "advance", text: `Thank you. Let's move on to the next part: ${next.title.toLowerCase()}. ${next.questions[0]}`, patch: {} };
  };

  if (directive.kind === "must_advance") return bridgeTo(directive.toIndex);

  const answer = input.lastAnswer;
  const count = words(answer).length;

  if (round.type === "candidate_questions") {
    if (!saysNoMore(answer) && looksLikeQuestion(answer)) {
      const found = answerFromJobDescription(answer, input.jobDescription);
      const reply = found
        ? `From the job description I was given: ${found}`
        : `The job description I was given doesn't cover that, so I won't guess. The recruitment team can follow up with you on it.`;
      return { action: "stay", text: `${reply} What else would you like to know?`, patch: {} };
    }
    return directive.canAdvance || saysNoMore(answer) ? bridgeTo(state.roundIndex + 1) : { action: "stay", text: round.questions[1]!, patch: {} };
  }

  // A question from the candidate in the middle of another round is answered from the job description too.
  if (count <= 25 && /\?\s*$/.test(answer)) {
    const found = answerFromJobDescription(answer, input.jobDescription);
    const reply = found
      ? `From the job description I was given: ${found}`
      : `The job description I was given doesn't cover that, so I won't guess. The recruitment team can follow up with you on it.`;
    const pending = round.questions[Math.max(0, state.seedIndex - 1) % round.questions.length]!;
    return { action: "stay", text: `${reply} Coming back to my question: ${pending}`, patch: {} };
  }

  // Adaptive follow-ups: one for a thin answer, one for an answer with a notable specific.
  if (state.followUps < 1 && count < 20) {
    return {
      action: "stay",
      text: `I'd like to understand that in more detail. Please give one specific example. What was the situation? What did you do yourself? What was the result?`,
      patch: { followUps: state.followUps + 1 },
    };
  }
  const figure = findFigure(answer);
  if (state.followUps < 1 && figure && count >= 20) {
    return {
      action: "stay",
      text: `You mentioned ${figure}. How did you measure that, and which part of the result came from your own work?`,
      patch: { followUps: state.followUps + 1 },
    };
  }

  const planned = Math.min(round.questions.length, Math.max(1, Math.round(round.minutes / 2)));
  if (directive.canAdvance && state.seedIndex >= planned && state.roundIndex < guide.rounds.length - 1) {
    return bridgeTo(state.roundIndex + 1);
  }
  const nextSeed = round.questions[state.seedIndex % round.questions.length]!;
  return { action: "stay", text: `Thank you. ${nextSeed}`, patch: { seedIndex: state.seedIndex + 1, followUps: 0 } };
}
