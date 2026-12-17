/** Writes the interviewer's line for one turn: fixed wording, the model's guarded words, a neutral fallback, or the scripted interviewer. */

import type { Guide } from "@/lib/guide/schema";
import type { Job, Turn } from "@/lib/db/schema";
import { llmBackend } from "@/lib/env";
import { logError, logInfo } from "@/lib/log";
import { LlmUnavailable, streamReply } from "@/lib/llm";
import { sleep } from "@/lib/sleep";
import type { StageRef } from "@/lib/stages/guide";
import { closingLine, coreLine, fallbackLead, stepTail } from "./fixed-lines";
import { mockReply } from "./mock";
import type { Step } from "./plan";
import { stablePrompt, toMessages, turnPrompt } from "./prompt";
import { createReplyGuard, type GuardRules } from "./reply-guard";
import type { Action, Directive, InterviewState } from "./state";
import { createTagParser } from "./tag-parser";

export type ReplyContext = {
  job: Job;
  guide: Guide;
  stage: StageRef | null;
  continuity: string | null;
  state: InterviewState;
  directive: Directive | "kickoff";
  step: Step;
  history: Turn[];
  recent: string[];
  lastAnswer: string;
  firstName: string;
  agencyName: string;
};

export type ComposedReply = { text: string; requested: Action; patch: Partial<InterviewState>; usedMock: boolean };

/** What the model's own words may look like for each step. */
function guardRules(step: Step, action: Action): GuardRules {
  switch (step.kind) {
    case "hold":
      return { maxWords: 20, questions: 0 };
    case "stop":
      return { maxWords: 40, questions: 0 };
    case "repeat":
      return { maxWords: 25, questions: 0, echo: step.text };
    case "core":
      return { maxWords: 40, questions: 0, echo: `${step.question} ${step.redirect ?? ""}` };
    case "opening":
      return { maxWords: 60, questions: 0, praise: false, echo: step.question };
    case "bridge":
      return { maxWords: 60, questions: 0, echo: step.question };
    case "answer":
      return { maxWords: 70, questions: 0, echo: step.question, restate: step.clarify === true };
    case "probe":
      return action === "redirect" ? { maxWords: 30, questions: 0, echo: step.question } : { maxWords: 50, questions: 1, echo: step.question };
    case "closing":
      return { maxWords: 30, questions: 0 };
    default:
      return { maxWords: 70, questions: 1 };
  }
}

/** Wording that never calls the model: the goodbye, and a core question when no model is configured. */
function fixedLine({ step, state, firstName, agencyName, stage }: ReplyContext): string | null {
  if (step.kind === "closing") return closingLine(firstName, agencyName, stage);
  if (step.kind === "core" && llmBackend() === "none") return coreLine(state, step.question);
  return null;
}

/**
 * Streams the model's line through the reply guard, sending each sentence that passes. Tries twice when a model is configured.
 * `failed` is true when any attempt threw.
 */
async function modelLine(ctx: ReplyContext, sendText: (v: string) => void): Promise<{ text: string; requested: Action; failed: boolean }> {
  const attempts = llmBackend() === "none" ? 1 : 2;
  let text = "";
  let requested: Action = "stay";
  let failed = false;
  for (let attempt = 1; attempt <= attempts && !text.trim(); attempt++) {
    try {
      const parser = createTagParser();
      const held: { guard: ReturnType<typeof createReplyGuard> | null } = { guard: null };
      const emit = (part: string) => {
        text += part;
        sendText(part);
      };
      const release = (visible: string) => {
        if (!visible) return;
        held.guard ??= createReplyGuard(guardRules(ctx.step, parser.action));
        const ok = held.guard.push(visible);
        if (ok) emit(ok);
      };
      const stream = streamReply({
        stable: stablePrompt(ctx.job, ctx.guide, ctx.agencyName, ctx.stage ? { ref: ctx.stage, continuity: ctx.continuity } : null),
        volatile: turnPrompt(ctx.guide, ctx.state, ctx.directive, ctx.firstName, ctx.step, ctx.stage, ctx.recent),
        messages: toMessages(ctx.history),
      });
      for await (const delta of stream) {
        release(parser.push(delta));
        if (held.guard?.stopped) break;
      }
      release(parser.flush());
      const unfinished = held.guard?.flush();
      if (unfinished) emit(unfinished);
      if (held.guard?.rejected) logInfo("interview.reply_cut", `${ctx.step.kind}:${held.guard.rejected}`);
      requested = parser.action;
    } catch (error) {
      failed = true;
      if (!(error instanceof LlmUnavailable)) logError("interview.reply", error);
      if (error instanceof LlmUnavailable && (error.reason === "not_configured" || error.reason === "auth")) break;
      if (!text.trim() && attempt < attempts) await sleep(700);
    }
  }
  return { text, requested, failed };
}

/** Composes and sends the interviewer's whole line for the turn, ending with the guide's words for the step. */
export async function composeReply(ctx: ReplyContext, sendText: (v: string) => void): Promise<ComposedReply> {
  const { step, state } = ctx;
  const fixed = fixedLine(ctx);
  let text = "";
  let requested: Action = "stay";
  let failed = false;
  if (fixed) {
    text = fixed;
    sendText(text);
  } else {
    ({ text, requested, failed } = await modelLine(ctx, sendText));
  }
  if (!text.trim()) {
    const lead = fallbackLead(step, state, !failed);
    if (lead) {
      text = lead;
      sendText(text);
      if (step.kind === "probe") requested = "redirect";
    }
  }
  if (step.kind === "probe" && requested !== "redirect" && text.trim() && !/[?？]/.test(text)) requested = "redirect";
  const tail = text.trim() ? stepTail(step, requested, state.askedInRound) : null;
  if (tail) {
    text = `${text.trimEnd()} ${tail}`;
    sendText(` ${tail}`);
  }
  if (text.trim()) return { text, requested, patch: {}, usedMock: false };

  const reply = mockReply({ guide: ctx.guide, state, directive: ctx.directive, lastAnswer: ctx.lastAnswer, candidateFirstName: ctx.firstName, agencyName: ctx.agencyName, jobDescription: ctx.job.description, step });
  sendText(reply.text);
  return { text: reply.text, requested: reply.action, patch: step.kind === "legacy" ? reply.patch : {}, usedMock: true };
}
