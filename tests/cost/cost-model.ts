// Estimates the prompt-cache reads, writes and dollars of the model requests one fixture interview sends.
import { reply } from "./fixture";

type Message = { role: string; content: unknown };
type Block = { key: string; tokens: number; breakpoint: boolean };
type CallCost = { model: string; total: number; read: number; write: number; uncached: number; output: number };
export type RecordedCall = { backend: "claude" | "gateway"; params: Record<string, unknown> & { model: string } };

export const tokens = (chars: number) => Math.ceil(chars / 4);
const MESSAGE_OVERHEAD = 4;
export const MIN_CACHEABLE = 512;

const PRICES_PER_MILLION = {
  haiku: { input: 0.1, output: 0.5, read: 0.01, write: 0.125 },
  opus: { input: 4, output: 20, read: 0.2, write: 5 },
};

export const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((b) => (b as { text?: string }).text ?? "").join("") : "";
export const marked = (content: unknown) => Array.isArray(content) && content.some((b) => (b as { cache_control?: unknown }).cache_control);

/** Returns the per-turn instruction of a Claude or gateway request. */
export function directiveOf(p: Record<string, unknown>): string {
  const messages = (p.messages as Message[]) ?? [];
  const last = messages[messages.length - 1];
  if (last?.role === "system") return textOf(last.content);
  if (Array.isArray(p.system)) return (p.system as { text: string }[])[1]?.text ?? "";
  return String(p.instructions ?? "");
}

function messageBlock(m: Message, breakpoint: boolean): Block {
  const text = textOf(m.content);
  return { key: `${m.role}:${text}`, tokens: tokens(text.length) + MESSAGE_OVERHEAD, breakpoint };
}

/** A Claude API request as the provider renders it for caching: system blocks, then messages, in order. */
function claudeBlocks(p: Record<string, unknown>): Block[] {
  const system = (p.system as { text: string; cache_control?: unknown }[]).map((b) => ({ key: `system:${b.text}`, tokens: tokens(b.text.length), breakpoint: Boolean(b.cache_control) }));
  const messages = (p.messages as Message[]).map((m) => messageBlock(m, marked(m.content)));
  return [...system, ...messages];
}

/** A gateway request: the instructions, then the messages, with one cache marker at the end when gateway caching is on. */
function gatewayBlocks(p: Record<string, unknown>): Block[] {
  const caching = (p.providerOptions as { gateway?: { caching?: string } } | undefined)?.gateway?.caching === "auto";
  const instructions = String(p.instructions ?? "");
  const blocks: Block[] = [{ key: `system:${instructions}`, tokens: tokens(instructions.length), breakpoint: false }];
  for (const m of (p.messages as Message[]) ?? []) blocks.push(messageBlock(m, false));
  if (caching) blocks[blocks.length - 1]!.breakpoint = true;
  return blocks;
}

/** Splits each request's input into cache reads, cache writes and uncached tokens, given what earlier requests wrote. */
function costCalls(calls: { blocks: Block[]; model: string; output: number }[]): CallCost[] {
  const writtenAt = new Map<string, number>();
  return calls.map(({ blocks, model, output }) => {
    const prefix: string[] = [];
    let pos = 0;
    let read = 0;
    let lastBreak = 0;
    const keys: string[] = [];
    for (const b of blocks) {
      prefix.push(b.key);
      pos += b.tokens;
      const key = prefix.join("\u0000");
      keys.push(key);
      const hit = writtenAt.get(key);
      if (hit !== undefined) read = Math.max(read, hit);
      if (b.breakpoint) lastBreak = pos;
    }
    const total = pos;
    const cacheable = lastBreak >= MIN_CACHEABLE;
    if (cacheable) {
      let at = 0;
      blocks.forEach((b, i) => {
        at += b.tokens;
        if (b.breakpoint && at >= MIN_CACHEABLE) writtenAt.set(keys[i]!, at);
      });
    }
    const covered = Math.min(read, lastBreak);
    const write = cacheable ? Math.max(0, lastBreak - covered) : 0;
    const effectiveRead = cacheable ? covered : 0;
    return { model, total, read: effectiveRead, write, uncached: total - effectiveRead - write, output };
  });
}

function dollars(c: CallCost): number {
  const p = /opus/.test(c.model) ? PRICES_PER_MILLION.opus : PRICES_PER_MILLION.haiku;
  return (c.uncached * p.input + c.read * p.read + c.write * p.write + c.output * p.output) / 1e6;
}

/** Totals the tokens, dollars and spoken characters of one interview's model requests and signed sentences. */
export function summarize(run: { calls: RecordedCall[]; sentences: { v?: string }[] }) {
  const backend = run.calls[0]!.backend;
  const costed = costCalls(
    run.calls.map(({ params }) => ({
      blocks: backend === "claude" ? claudeBlocks(params) : gatewayBlocks(params),
      model: params.model,
      output: tokens(reply(directiveOf(params)).length),
    })),
  );
  const sum = (f: (c: CallCost) => number) => costed.reduce((a, c) => a + f(c), 0);
  return {
    backend,
    model: run.calls[0]!.params.model,
    calls: costed.length,
    perCall: costed,
    input: sum((c) => c.total),
    uncached: sum((c) => c.uncached),
    read: sum((c) => c.read),
    write: sum((c) => c.write),
    output: sum((c) => c.output),
    dollars: sum(dollars),
    sentences: run.sentences.length,
    ttsChars: run.sentences.reduce((a, s) => a + (s.v?.length ?? 0), 0),
  };
}
