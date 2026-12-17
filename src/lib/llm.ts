// Every text-model call: the Claude API through the Anthropic SDK when configured, else the Vercel AI Gateway through the AI SDK.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { generateText, streamText, Output } from "ai";
import type { z } from "zod";
import { llmBackend, models } from "./env";
import { logError, logInfo } from "./log";

export class LlmUnavailable extends Error {
  constructor(public reason: "not_configured" | "refused" | "auth" | "rate_limited" | "failed" | "invalid_output") {
    super(`LLM unavailable: ${reason}`);
  }
}

export type ChatMessage = { role: "user" | "assistant"; content: string };
type Effort = "low" | "medium" | "high";
type ReplyOpts = { stable: string; volatile: string; messages: ChatMessage[] };

let claudeClient: Anthropic | undefined;
const claude = () => (claudeClient ??= new Anthropic({ timeout: 90_000, maxRetries: 1 }));

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Request params that let models with server-side fallbacks re-run a safety refusal on a fallback model. */
function fallbackParams(model: string) {
  return /^claude-(fable-5|opus-5|sonnet-5-5)/.test(model) ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {};
}

/** Maps SDK errors to an LlmUnavailable reason. */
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

/** Logs one line per finished reply: the billed token counts and how long the candidate waited for its first word. */
function logTurn(model: string, startedAt: number, firstTextAt: number | null, usage: TurnUsage) {
  logInfo("llm.turn", "reply streamed", { model, firstTextMs: firstTextAt === null ? null : firstTextAt - startedAt, totalMs: Date.now() - startedAt, ...usage });
}

async function* streamClaudeReply(opts: ReplyOpts): AsyncGenerator<string, { source: string }> {
  const model = models.claudeInterview();
  try {
    const last = opts.messages.length - 1;
    const endsWithUser = opts.messages[last]?.role === "user";
    const messages: Anthropic.Beta.BetaMessageParam[] = opts.messages.map((m, i) =>
      i === last
        ? { role: m.role, content: [{ type: "text", text: m.content, cache_control: { type: "ephemeral" } }] }
        : { role: m.role, content: m.content },
    );
    if (endsWithUser) messages.push({ role: "system", content: opts.volatile });
    const stable = { type: "text" as const, text: opts.stable, cache_control: { type: "ephemeral" as const } };
    const stream = claude().beta.messages.stream({
      model,
      max_tokens: 2000,
      output_config: { effort: "low" },
      system: endsWithUser ? [stable] : [stable, { type: "text", text: opts.volatile }],
      messages,
      ...fallbackParams(model),
    });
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

async function* streamGatewayReply(opts: ReplyOpts): AsyncGenerator<string, { source: string }> {
  const model = models.gatewayInterview();
  let failed = false;
  const abort = new AbortController();
  const watchdog = streamWatchdog(() => abort.abort());
  const startedAt = Date.now();
  let firstTextAt: number | null = null;
  const result = streamText({
    model,
    instructions: `${opts.stable}\n\n${opts.volatile}`,
    messages: opts.messages,
    reasoning: "low",
    maxOutputTokens: 2000,
    maxRetries: 1,
    abortSignal: abort.signal,
    onError: ({ error }) => {
      failed = true;
      logFailure("streamReply(gateway)", error);
    },
  });
  let readToEnd = false;
  try {
    for await (const delta of result.textStream) {
      watchdog.beat();
      firstTextAt ??= Date.now();
      yield delta;
    }
    readToEnd = true;
  } finally {
    watchdog.stop();
    if (!readToEnd) logTurn(model, startedAt, firstTextAt, {});
  }
  if (failed) throw new LlmUnavailable("failed");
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

/**
 * Streams one interviewer reply as text deltas. `stable` is the system prompt part that stays the same for the whole
 * interview and is cached on the Claude API; `volatile` holds the per-turn directive.
 */
export async function* streamReply(opts: ReplyOpts): AsyncGenerator<string, { source: string }> {
  const backend = llmBackend();
  if (backend === "none") throw new LlmUnavailable("not_configured");
  return yield* backend === "claude" ? streamClaudeReply(opts) : streamGatewayReply(opts);
}
