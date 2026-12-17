/** Wording the interviewer says that no model writes: the goodbye, neutral lead-ins, and the guide's words added after the model's. */

import type { Guide } from "@/lib/guide/schema";
import type { StageRef } from "@/lib/stages/guide";
import { squashSentence } from "@/lib/voice/sentence";
import { createSentenceSplitter } from "@/lib/voice/speaker";
import type { Action, InterviewState } from "./state";
import type { Step } from "./plan";

export const INTERVIEWER_NAME = "Anna";

/** What Anna says about who decides the outcome. */
export const closingStatement = (agency: string) =>
  `A recruiter at ${agency} reads the transcript and decides the next step. The AI does not make that decision. If there is a next step, the recruiter will contact you.`;

export const ACKNOWLEDGEMENTS = ["Thank you.", "Thanks, that's helpful.", "Understood, thank you."];
const acknowledgement = (state: InterviewState) => ACKNOWLEDGEMENTS[state.askedInRound % ACKNOWLEDGEMENTS.length]!;
export const coreLine = (state: InterviewState, question: string) => `${acknowledgement(state)} ${question}`;

/** The neutral line said when the model cannot write the line for a step. `cut` is true when the model answered but every sentence was cut. */
export function fallbackLead(step: Step, state: InterviewState, cut: boolean): string | null {
  switch (step.kind) {
    case "core":
      return acknowledgement(state);
    case "probe":
    case "answer":
    case "bridge":
      return cut ? acknowledgement(state) : null;
    case "repeat":
      return step.why === "unheard" ? "Sorry, I didn't catch that." : "Of course.";
    case "hold":
      return "Of course, take your time.";
    case "stop":
      return "That's completely fine. You can stop at any time using the stop option on the page.";
    default:
      return null;
  }
}

/** Anna's whole goodbye. */
export const closingLine = (firstName: string, agency: string, stage?: StageRef | null) =>
  `Thank you, ${firstName}. That brings us to the end of ${stage && stage.n < stage.m ? `stage ${stage.n} of ${stage.m}: ${stage.title}` : "the interview"}. ${closingStatement(agency)} Goodbye for now.`;

/** Phrases that lead back to the guide's question after a side answer, used in rotation. */
export const ANSWER_BRIDGES = ["Coming back to my question:", "Back to where we were:", "Picking up where we left off:", "To pick that up again:"] as const;
const answerBridge = (n: number) => ANSWER_BRIDGES[Math.abs(n) % ANSWER_BRIDGES.length]!;

/**
 * The squashed sentences every candidate of this job hears word for word: each guide question, alone and after each answer bridge,
 * and the goodbye's sentences that do not carry the first name. Split the way the turn stream splits its sentences.
 */
export function sharedSentences(guide: Guide, firstName: string, agency: string, stage?: StageRef | null): Set<string> {
  const out = new Set<string>();
  const add = (text: string, keep: (sentence: string) => boolean = () => true) => {
    const splitter = createSentenceSplitter((s) => {
      const sentence = squashSentence(s);
      if (keep(sentence)) out.add(sentence);
    });
    splitter.push(`${text} `);
    splitter.flush();
  };
  for (const round of guide.rounds) {
    for (const question of round.questions) {
      add(question);
      for (const bridge of ANSWER_BRIDGES) add(`${bridge} ${question}`);
    }
  }
  add(closingLine(firstName, agency, stage), (s) => firstName.trim() !== "" && !s.includes(firstName));
  return out;
}

/** The guide's words added after whatever the model or the scripted interviewer wrote for this step, or null. */
export function stepTail(step: Step, action: Action = "stay", n = 0): string | null {
  switch (step.kind) {
    case "core":
      return action === "redirect" && step.redirect ? step.redirect : step.question;
    case "opening":
    case "bridge":
      return step.question;
    case "repeat":
      return step.text;
    case "answer":
      return `${answerBridge(n)} ${step.question}`;
    case "probe":
      return action === "redirect" ? step.question : null;
    default:
      return null;
  }
}
