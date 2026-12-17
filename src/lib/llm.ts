import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { generateText, streamText, Output } from "ai";
import type { z } from "zod";
import { llmBackend, models } from "./env";
import { logError, logInfo } from "./log";

// One place for every text-model call. Order of preference:
//   1. Claude API through the official Anthropic SDK
//   2. Vercel AI Gateway through the AI SDK ("provider/model" strings)
// Callers handle LlmUnavailable by switching to the scripted demo path.

export class LlmUnavailable extends Error {
  constructor(public reason: "not_configured" | "refused" | "auth" | "rate_limited" | "failed" | "invalid_output") {
    super(`LLM unavailable: ${reason}`);
  }
}

export type ChatMessage = { role: "user" | "assistant"; content: string };
type Effort = "low" | "medium" | "high";

let claudeClient: Anthropic | undefined;
// Explicit limits: the SDK default is a 10-minute timeout with two retries.
const claude = () => (claudeClient ??= new Anthropic({ timeout: 90_000, maxRetries: 1 }));

const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** Models whose safety refusals can be re-run server-side on a fallback model. */
const supportsFallbacks = (model: string) => /^claude-(fable-5|opus-5|sonnet-5-5)/.test(model);

function fallbackParams(model: string) {
  return supportsFallbacks(model) ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {};
}

/** Maps SDK errors to a reason without ever echoing request details or credentials. */
function toUnavailable(error: unknown): LlmUnavailable {
  if (error instanceof LlmUnavailable) return error;
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return new LlmUnavailable("auth");
  }
  if (error instanceof Anthropic.RateLimitError) return new LlmUnavailable("rate_limited");
  return new LlmUnavailable("failed");
}

const logFailure = (where: string, error: unknown) => logError(`llm.${where}`, error);

/** Generates an object that conforms to `schema`. */
export async function generateStructured<S extends z.ZodType>(opts: {
  schema: S;
  system: string;
  prompt: string;
  effort?: Effort;
  timeoutMs?: number;
}): Promise<{ data: z.infer<S>; source: string }> {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const backend = llmBackend();
  if (backend === "none") throw new LlmUnavailable("not_configured");

  if (backend === "claude") {
    const model = models.claudeAnalysis();
    try {
      const response = await claude().beta.messages.parse({
        model,
        max_tokens: 16000,
        system: opts.system,
        messages: [{ role: "user", content: opts.prompt }],
        output_config: { effort: opts.effort ?? "medium", format: betaZodOutputFormat(opts.schema) },
        ...fallbackParams(model),
      }, { timeout: timeoutMs });
      if (response.stop_reason === "refusal") throw new LlmUnavailable("refused");
      if (response.parsed_output == null) throw new LlmUnavailable("invalid_output");
      return { data: response.parsed_output as z.infer<S>, source: response.model };
    } catch (error) {
      if (!(error instanceof LlmUnavailable)) logFailure("generateStructured", error);
      throw toUnavailable(error);
    }
  }

  const model = models.gatewayAnalysis();
  try {
    const { output } = await generateText({
      model,
      instructions: opts.system,
      prompt: opts.prompt,
      output: Output.object({ schema: opts.schema }),
      abortSignal: AbortSignal.timeout(timeoutMs),
    });
    return { data: output as z.infer<S>, source: model };
  } catch (error) {
    logFailure("generateStructured(gateway)", error);
    throw new LlmUnavailable("failed");
  }
}

const STREAM_IDLE_MS = 20_000;
const STREAM_TOTAL_MS = 90_000;

/** Aborts a model stream that stops sending for too long, or runs past the overall limit. */
function streamWatchdog(abort: () => void) {
  let idle = setTimeout(abort, STREAM_IDLE_MS);
  const total = setTimeout(abort, STREAM_TOTAL_MS);
  return {
    beat() {
      clearTimeout(idle);
      idle = setTimeout(abort, STREAM_IDLE_MS);
    },
    stop() {
      clearTimeout(idle);
      clearTimeout(total);
    },
  };
}

type TurnUsage = { input?: number; cacheRead?: number; cacheWrite?: number; output?: number; reasoning?: number };

/**
 * One line per finished reply: the tokens it was billed for, and how long the candidate waited for its first word.
 * Counts only, never text. It shows in production whether the cached prefix is read back and what thinking adds.
 */
function logTurn(model: string, startedAt: number, firstTextAt: number | null, usage: TurnUsage) {
  logInfo("llm.turn", "reply streamed", { model, firstTextMs: firstTextAt === null ? null : firstTextAt - startedAt, totalMs: Date.now() - startedAt, ...usage });
}

/**
 * Streams one interviewer reply as text deltas.
 * `stable` is the part of the system prompt that does not change during an
 * interview (cached on the Claude API); `volatile` holds the per-turn directive.
 */
export async function* streamReply(opts: {
  stable: string;
  volatile: string;
  messages: ChatMessage[];
}): AsyncGenerator<string, { source: string }> {
  const backend = llmBackend();
  if (backend === "none") throw new LlmUnavailable("not_configured");

  if (backend === "claude") {
    const model = models.claudeInterview();
    try {
      // Caching: the system prompt and the transcript so far are the same on every
      // turn, so both carry a cache marker and later turns read them from cache.
      // The per-turn instruction changes every time, so it goes last, as a system
      // message after the transcript, where it cannot invalidate anything before it.
      const last = opts.messages.length - 1;
      const endsWithUser = opts.messages[last]?.role === "user";
      const messages: Anthropic.Beta.BetaMessageParam[] = opts.messages.map((m, i) =>
        i === last
          ? { role: m.role, content: [{ type: "text", text: m.content, cache_control: { type: "ephemeral" } }] }
          : { role: m.role, content: m.content },
      );
      if (endsWithUser) messages.push({ role: "system", content: opts.volatile });
      const stream = claude().beta.messages.stream({
        model,
        max_tokens: 2000,
        // Spoken replies are short; low effort keeps the turn latency down.
        output_config: { effort: "low" },
        system: endsWithUser
          ? [{ type: "text", text: opts.stable, cache_control: { type: "ephemeral" } }]
          : [
              { type: "text", text: opts.stable, cache_control: { type: "ephemeral" } },
              { type: "text", text: opts.volatile },
            ],
        messages,
        ...fallbackParams(model),
      });
      // The client timeout covers the wait for a response; this covers a stream
      // that opens and then goes silent, and caps the whole reply.
      const watchdog = streamWatchdog(() => stream.abort());
      const startedAt = Date.now();
      let firstTextAt: number | null = null;
      try {
        for await (const event of stream) {
          watchdog.beat();
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            firstTextAt ??= Date.now();
            yield event.delta.text;
          }
        }
      } finally {
        watchdog.stop();
        // A reply the engine left early (the guard stopped it) is still the message in progress, with what was billed so far.
        const message = stream.currentMessage ?? stream.receivedMessages.at(-1);
        if (message) {
          const { usage } = message;
          logTurn(message.model, startedAt, firstTextAt, { input: usage.input_tokens, cacheRead: usage.cache_read_input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0, output: usage.output_tokens });
        }
      }
      const final = await stream.finalMessage();
      if (final.stop_reason === "refusal") throw new LlmUnavailable("refused");
      return { source: final.model };
    } catch (error) {
      if (!(error instanceof LlmUnavailable)) logFailure("streamReply", error);
      throw toUnavailable(error);
    }
  }

  const model = models.gatewayInterview();
  let failed = false;
  const gatewayAbort = new AbortController();
  const gatewayWatchdog = streamWatchdog(() => gatewayAbort.abort());
  const startedAt = Date.now();
  let firstTextAt: number | null = null;
  const result = streamText({
    model,
    instructions: `${opts.stable}\n\n${opts.volatile}`,
    messages: opts.messages,
    // The same limits as the Claude API route above: low effort, the same output cap, and one retry, so a failing
    // provider costs the candidate one backoff before the engine's own second attempt, not two.
    reasoning: "low",
    maxOutputTokens: 2000,
    maxRetries: 1,
    abortSignal: gatewayAbort.signal,
    onError: ({ error }) => {
      failed = true;
      logFailure("streamReply(gateway)", error);
    },
  });
  let readToEnd = false;
  try {
    for await (const delta of result.textStream) {
      gatewayWatchdog.beat();
      firstTextAt ??= Date.now();
      yield delta;
    }
    readToEnd = true;
  } finally {
    gatewayWatchdog.stop();
    // Reading the count would consume the rest of a reply the engine left early, so only its timing is logged.
    if (!readToEnd) logTurn(model, startedAt, firstTextAt, {});
  }
  if (failed) throw new LlmUnavailable("failed");
  // Logged when the count arrives, without holding up the turn; a count that never arrives is not an error of the turn.
  void result.usage.then(
    (usage) =>
      logTurn(model, startedAt, firstTextAt, {
        input: usage.inputTokens,
        cacheRead: usage.inputTokenDetails?.cacheReadTokens,
        cacheWrite: usage.inputTokenDetails?.cacheWriteTokens,
        output: usage.outputTokens,
        reasoning: usage.outputTokenDetails?.reasoningTokens,
      }),
    () => {},
  );
  return { source: model };
}
