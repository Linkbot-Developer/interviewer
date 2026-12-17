// What one AI interview sends to the paid services, measured on a fixed 15-answer interview run through the real engine.
// The provider SDKs are replaced at the module boundary, so the numbers come from the exact requests src/lib/llm.ts builds
// and the exact sentences the turn stream signs for /api/tts. Nothing leaves the process.
//   COST_REPORT=1 pnpm exec vitest run tests/cost/interview-cost --silent=false
// Tokens are estimated as characters / 4. Thinking tokens are not counted: the provider reports them only in live usage.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

type Params = Record<string, unknown> & { model: string };
const sdk = vi.hoisted(() => ({
  calls: [] as { backend: "claude" | "gateway"; params: Record<string, unknown> & { model: string }; startedAt: number }[],
  reply: (_directive: string): string => "[[stay]] Understood.",
  offered: 0,
  pulled: 0,
  closedEarly: 0,
}));

/** Streams `text` word by word, the way the provider does, and counts what the caller actually read. */
function chunks(text: string): string[] {
  return text.match(/\S+\s*/g) ?? [];
}

vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error {}
  class AuthenticationError extends APIError {}
  class PermissionDeniedError extends APIError {}
  class RateLimitError extends APIError {}
  class Anthropic {
    static APIError = APIError;
    static AuthenticationError = AuthenticationError;
    static PermissionDeniedError = PermissionDeniedError;
    static RateLimitError = RateLimitError;
    beta = {
      messages: {
        stream: (params: Params) => {
          sdk.calls.push({ backend: "claude", params, startedAt: Date.now() });
          const messages = params.messages as { role: string; content: unknown }[];
          const system = params.system as { text: string }[];
          const last = messages[messages.length - 1]!;
          const directive = last.role === "system" ? String(last.content) : (system[1]?.text ?? "");
          const parts = chunks(sdk.reply(directive));
          sdk.offered += parts.length;
          // Like the SDK: the message in progress while streaming, moved to receivedMessages once the stream ends.
          const message = { stop_reason: "end_turn", model: params.model, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
          const handle = {
            currentMessage: message as typeof message | undefined,
            receivedMessages: [] as (typeof message)[],
            [Symbol.asyncIterator]() {
              let i = 0;
              return {
                next: async () => {
                  if (i >= parts.length) {
                    handle.currentMessage = undefined;
                    handle.receivedMessages = [message];
                    return { done: true, value: undefined };
                  }
                  sdk.pulled += 1;
                  return { done: false, value: { type: "content_block_delta", delta: { type: "text_delta", text: parts[i++]! } } };
                },
                return: async () => {
                  if (i < parts.length) sdk.closedEarly += 1;
                  i = parts.length;
                  return { done: true, value: undefined };
                },
              };
            },
            abort() {},
            finalMessage: async () => message,
          };
          return handle;
        },
        parse: async () => {
          throw new Error("report generation is measured by its own owner");
        },
      },
    };
  }
  return { default: Anthropic };
});

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: async () => {
      throw new Error("structured generation is not measured here");
    },
    streamText: (opts: Params) => {
      sdk.calls.push({ backend: "gateway", params: opts, startedAt: Date.now() });
      const messages = (opts.messages as { role: string; content: unknown }[]) ?? [];
      const last = messages[messages.length - 1];
      const directive = last?.role === "system" ? String(last.content) : String(opts.instructions ?? "");
      const parts = chunks(sdk.reply(directive));
      sdk.offered += parts.length;
      return {
        usage: Promise.resolve({ inputTokens: 0, outputTokens: 0, inputTokenDetails: {}, outputTokenDetails: {} }),
        textStream: {
          [Symbol.asyncIterator]() {
            let i = 0;
            return {
              next: async () => {
                if (i >= parts.length) return { done: true, value: undefined };
                sdk.pulled += 1;
                return { done: false, value: parts[i++]! };
              },
              return: async () => {
                if (i < parts.length) sdk.closedEarly += 1;
                i = parts.length;
                return { done: true, value: undefined };
              },
            };
          },
        },
      };
    },
  };
});

import { openDb, type Db } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { runTurn } from "@/lib/interview/engine";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite } from "@/lib/invite";
import { readSentence } from "@/lib/voice/sentence";

// ---------- the fixture interview ----------

const JOB = {
  title: "Senior Backend Engineer",
  seniority: "Senior",
  lengthMinutes: 30,
  language: "en-US",
  description: `We are hiring a Senior Backend Engineer to join the payments platform team at a fast-growing logistics company. You will design, build and run the services that move money between shippers, carriers and warehouses in twelve countries.

What you will do:
- Own the design and delivery of backend services in TypeScript and Node.js, running on AWS with Docker and Kubernetes.
- Build reliable REST and GraphQL APIs used by our web and mobile apps and by partner integrations.
- Model and query data in PostgreSQL, and keep it consistent across services with events and idempotent jobs.
- Improve observability, on-call runbooks and incident response; you will be part of a weekly on-call rotation.
- Review code, mentor two mid-level engineers, and help the team plan the roadmap with product and finance stakeholders.
- Keep the platform secure and compliant with PCI DSS, including access reviews and audit evidence.

What we are looking for:
- Six or more years building production backend systems, at least two of them on payment, billing or ledger systems.
- Strong TypeScript or another typed language, and solid SQL.
- Experience running services on AWS, with CI/CD pipelines and infrastructure as code.
- A track record of leading a project from design to launch, and of improving reliability with measurable results.
- Clear written communication in English; most of the team is remote across Asia and Europe.

Nice to have: experience with double-entry ledgers, currency conversion, fraud signals, or Kafka.

We offer a hybrid setup with an office in Jakarta, a learning budget, and private health cover. The interview process has an AI interview, a technical session with two engineers, and a final conversation with the head of engineering.`,
};

/** Fifteen answers of the lengths people actually give, with one "say that again", one "I don't know" and one question about the role. */
const ANSWERS = [
  "Sure. I have been a backend engineer for about eight years. I started at a bank building internal reporting tools in Java, then moved to an e-commerce company where I worked on the checkout and the payment service for four years. For the last two years I have led a small team on the billing platform of a software company, mostly TypeScript on AWS. I applied because payments across several countries is exactly the problem I want to keep working on, and logistics is a domain I find interesting.",
  "I think the ledger migration at my current job. We moved invoices and payments from a single shared database into a proper double-entry ledger service. It took about five months, we did it without downtime, and the finance team stopped doing manual reconciliation at the end of each month, which used to take them three days.",
  "Can you repeat that?",
  "I am looking for a team that owns a critical system end to end, where reliability really matters, and where I can keep growing as a technical lead without moving fully into management.",
  "We had a problem where payment webhooks from our provider were sometimes processed twice, so a few customers were charged twice. My task was to stop it quickly and make sure it could not happen again. I added an idempotency key table in PostgreSQL, made the handler check and record the key in the same transaction, and added an alert on duplicate attempts. I also wrote a script to find and refund the affected charges. After that we had zero double charges in the following year, and we reused the pattern for three other integrations.",
  "I don't know, I have not really had a conflict like that.",
  "There was a disagreement with a product manager about launching a new pricing page before the billing changes were fully tested. I asked for a short meeting, showed the list of failing edge cases and what each would cost us in refunds, and we agreed to launch to ten percent of customers first. We fixed two bugs in that phase and launched to everyone a week later.",
  "I would start from the business events: a shipment is booked, picked up, delivered, and each of those creates entries in a ledger with a debit and a credit side. I would keep the ledger append-only and make every write idempotent, with an outbox table so the events are published reliably to the other services. For currency I would store the amount in minor units with the currency code and the exchange rate used, and never convert in place.",
  "Is the role remote?",
  "For latency I would first measure where the time goes with tracing, because often it is the database. In my last project the p95 of the invoice API was around 1.2 seconds, and after adding two indexes, removing an N plus one query and caching the tax rules, it went down to about 180 milliseconds.",
  "I would page the on-call, check the dashboards to see whether it is our side or the provider, and if payments are failing I would switch traffic to the backup provider we keep configured. Then I would post an update in the incident channel every fifteen minutes, and after it is fixed I would write a blameless review with the timeline and two or three concrete follow-ups.",
  "I would talk to the engineer privately first to understand what is going on, whether it is unclear requirements, too much work, or something outside work. Then we would agree on a small, concrete goal for the next sprint and I would pair with them on the first part.",
  "What does the on-call rotation look like?",
  "Not really, I think you covered the important parts. I would just like to say that I am excited about the multi-country payments work.",
  "Thank you, that was all from me.",
];

/** What the model writes for each kind of per-turn instruction: short spoken lines, as the prompt asks for. */
function reply(directive: string): string {
  if (directive.includes("The interview is starting now")) return "[[stay]] Hi Ana, I'm Anna, an AI interviewer, and our conversation today has six short parts.";
  if (directive.includes("exactly one gentle follow-up")) return "[[stay]] That's a normal answer. Have you come across anything similar on another team?";
  if (directive.includes("Ask exactly one short follow-up")) return "[[stay]] Got it. What was your own part in getting that down?";
  if (directive.includes("bridge in one short sentence to the next part")) return "[[advance]] Thanks, that covers this part.";
  if (directive.includes("The candidate has asked you something")) return "[[stay]] The job description mentions a hybrid setup with an office in Jakarta, and the recruitment team can tell you more.";
  if (directive.includes("Write a short lead-in")) return "[[stay]] Mm-hm, so the ledger work took about five months.";
  if (directive.includes("did not catch that") || directive.includes("happy to repeat it")) return "[[stay]] Sure, here it is again.";
  // The unscored closing rounds: the model rephrases the seed questions itself.
  if (directive.includes("Current round:")) return "[[stay]] Understood. Is there anything you'd like to ask me about the role or the team?";
  return "[[stay]] Right.";
}

// ---------- measuring ----------

const tokens = (chars: number) => Math.ceil(chars / 4);
const MESSAGE_OVERHEAD = 4;
/** The provider's minimum cacheable prefix for the current Claude models (claude-api skill, prompt-caching reference). */
const MIN_CACHEABLE = 512;

type Block = { key: string; tokens: number; breakpoint: boolean; volatile: boolean };

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((b) => (b as { text?: string }).text ?? "").join("") : "";
const marked = (content: unknown) => Array.isArray(content) && content.some((b) => (b as { cache_control?: unknown }).cache_control);

/** A Claude API request as the provider renders it for caching: system blocks, then messages, in order. */
function claudeBlocks(p: Record<string, unknown>): Block[] {
  const system = (p.system as { text: string; cache_control?: unknown }[]).map((b) => ({ key: `system:${b.text}`, tokens: tokens(b.text.length), breakpoint: Boolean(b.cache_control), volatile: !b.cache_control }));
  const messages = (p.messages as { role: string; content: unknown }[]).map((m) => {
    const text = textOf(m.content);
    return { key: `${m.role}:${text}`, tokens: tokens(text.length) + MESSAGE_OVERHEAD, breakpoint: marked(m.content), volatile: m.role === "system" };
  });
  return [...system, ...messages];
}

/** A gateway request: the instructions, then the messages. Cache markers come only from explicit provider options. */
function gatewayBlocks(p: Record<string, unknown>): Block[] {
  const caching = (p.providerOptions as { gateway?: { caching?: string } } | undefined)?.gateway?.caching === "auto";
  const instructions = String(p.instructions ?? "");
  const blocks: Block[] = [{ key: `system:${instructions}`, tokens: tokens(instructions.length), breakpoint: false, volatile: false }];
  for (const m of (p.messages as { role: string; content: unknown }[]) ?? []) {
    const text = textOf(m.content);
    blocks.push({ key: `${m.role}:${text}`, tokens: tokens(text.length) + MESSAGE_OVERHEAD, breakpoint: false, volatile: m.role === "system" });
  }
  if (caching) blocks[blocks.length - 1]!.breakpoint = true;
  return blocks;
}

type CallCost = { model: string; total: number; read: number; write: number; uncached: number; output: number; prefixKeys: string[] };

/** Splits one request's input into cache reads, cache writes and uncached tokens, given what earlier requests wrote. */
function costCalls(calls: { blocks: Block[]; model: string; output: number }[]): CallCost[] {
  const written = new Map<string, number>(); // prefix key -> token position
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
      const hit = written.get(key);
      if (hit !== undefined) read = Math.max(read, hit);
      if (b.breakpoint) lastBreak = pos;
    }
    const total = pos;
    const cacheable = lastBreak >= MIN_CACHEABLE;
    // Entries are written at every breakpoint of the request.
    if (cacheable) {
      let at = 0;
      blocks.forEach((b, i) => {
        at += b.tokens;
        if (b.breakpoint && at >= MIN_CACHEABLE) written.set(keys[i]!, at);
      });
    }
    const covered = Math.min(read, lastBreak);
    const write = cacheable ? Math.max(0, lastBreak - covered) : 0;
    const effectiveRead = cacheable ? covered : 0;
    return { model, total, read: effectiveRead, write, uncached: total - effectiveRead - write, output, prefixKeys: keys };
  });
}

/** List prices per million tokens (AI Gateway catalogue, read 2026-12-17; the same as Anthropic's list prices). */
const PRICES: Record<string, { input: number; output: number; read: number; write: number }> = {
  haiku: { input: 0.1, output: 0.5, read: 0.01, write: 0.125 },
  opus: { input: 4, output: 20, read: 0.2, write: 5 },
};
const priceOf = (model: string) => (/haiku/.test(model) ? PRICES.haiku! : /opus/.test(model) ? PRICES.opus! : PRICES.haiku!);
const dollars = (c: CallCost) => {
  const p = priceOf(c.model);
  return (c.uncached * p.input + c.read * p.read + c.write * p.write + c.output * p.output) / 1e6;
};

const ELEVEN_PER_CHAR = 0.04 / 1000;
const OPENAI_TTS_PER_CHAR = 0.015 / 1000;

type Event = { t: string; v?: string; n?: number; q?: number; sig?: string };

async function drain(stream: ReadableStream<Uint8Array>): Promise<Event[]> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let all = "";
  for (let r = await reader.read(); !r.done; r = await reader.read()) all += dec.decode(r.value);
  return all.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Event);
}

let db: Db;
let invites = 0;
const MIN = 60_000;

/** Runs the fixture interview for one new candidate and returns every model request and every signed sentence. */
async function interview(backend: "claude" | "gateway", opts: { rttMs?: number; name?: string } = {}) {
  if (backend === "claude") {
    process.env.ANTHROPIC_API_KEY = "test-not-a-real-key";
    delete process.env.AI_GATEWAY_API_KEY;
  } else {
    delete process.env.ANTHROPIC_API_KEY;
    process.env.AI_GATEWAY_API_KEY = "test-not-a-real-key";
  }
  invites += 1;
  const { candidate, token } = await createInvite(db, { jobId: "job-cost", name: opts.name ?? "Ana Putri", email: `ana${invites}@example.com`, ttlDays: 7 });
  const started = await consumeInvite(db, token, { state: initialState(), now: new Date(Date.now() - MIN) });
  if (!started.ok) throw new Error("could not start");
  const firstCall = sdk.calls.length;
  const sentences: Event[] = [];
  const beforeModel: number[] = [];
  let elapsed = 0;
  const turn = async (input: Parameters<typeof runTurn>[3]) => {
    await db.update(candidates).set({ startedAt: new Date(Date.now() - elapsed) }).where(eq(candidates.id, candidate.id));
    const [row] = await db.select().from(candidates).where(eq(candidates.id, candidate.id));
    const [job] = await db.select().from(jobs).where(eq(jobs.id, "job-cost"));
    const calls = sdk.calls.length;
    const t0 = Date.now();
    const release = opts.rttMs ? slowDatabase(opts.rttMs) : null;
    const events = await drain(await runTurn(db, row!, job!, input));
    release?.();
    if (sdk.calls.length > calls) beforeModel.push(sdk.calls[calls]!.startedAt - t0);
    sentences.push(...events.filter((e) => e.t === "s"));
    return events;
  };
  await turn({ kind: "continue" });
  for (const text of ANSWERS) {
    // About two minutes per answer, kept off whole minutes so a round's time budget never ends on a millisecond tie.
    elapsed += 2 * MIN + 7_000;
    const [row] = await db.select().from(candidates).where(eq(candidates.id, candidate.id));
    if (row!.status !== "started") break;
    const end = (await turn({ kind: "answer", text, source: "voice" })).find((e) => e.t === "end") as { state?: { done?: boolean } } | undefined;
    if (end?.state?.done) break;
  }
  return { candidateId: candidate.id, calls: sdk.calls.slice(firstCall), sentences, beforeModel };
}

/** Adds a fixed round trip to every database statement, to show how many waits sit in front of the model call. */
function slowDatabase(ms: number) {
  const client = (db as unknown as { $client: { execute: (...a: unknown[]) => Promise<unknown>; batch: (...a: unknown[]) => Promise<unknown> } }).$client;
  const execute = client.execute.bind(client);
  const batch = client.batch.bind(client);
  client.execute = async (...a: unknown[]) => {
    await new Promise((r) => setTimeout(r, ms));
    return execute(...a);
  };
  client.batch = async (...a: unknown[]) => {
    await new Promise((r) => setTimeout(r, ms));
    return batch(...a);
  };
  return () => {
    client.execute = execute;
    client.batch = batch;
  };
}

function summarize(run: Awaited<ReturnType<typeof interview>>) {
  const backend = run.calls[0]!.backend;
  const costed = costCalls(
    run.calls.map(({ params }) => ({
      blocks: backend === "claude" ? claudeBlocks(params) : gatewayBlocks(params),
      model: params.model,
      output: tokens(reply(directiveOf(params)).length),
    })),
  );
  const sum = (f: (c: CallCost) => number) => costed.reduce((a, c) => a + f(c), 0);
  const ttsChars = run.sentences.reduce((a, s) => a + (s.v?.length ?? 0), 0);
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
    ttsChars,
  };
}

function directiveOf(p: Record<string, unknown>): string {
  const messages = (p.messages as { role: string; content: unknown }[]) ?? [];
  const last = messages[messages.length - 1];
  if (last?.role === "system") return textOf(last.content);
  if (Array.isArray(p.system)) return (p.system as { text: string }[])[1]?.text ?? "";
  return String(p.instructions ?? "");
}

beforeAll(async () => {
  process.env.SESSION_SECRET = "interview-cost-test-secret-0123456789abcdef";
  process.env.ALLOW_DEMO_MODE = "true";
  for (const key of ["ELEVENLABS_API_KEY", "VERCEL_OIDC_TOKEN", "CLAUDE_INTERVIEW_MODEL", "GATEWAY_INTERVIEW_MODEL"]) delete process.env[key];
  sdk.reply = reply;
  db = await openDb(":memory:");
  const now = new Date();
  await db.insert(jobs).values({ id: "job-cost", ...JOB, status: "published", guide: templateGuide(JOB), createdAt: now, updatedAt: now });
});
afterAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.AI_GATEWAY_API_KEY;
});

describe("one fixture interview: what the live turns send", () => {
  let claudeRun: Awaited<ReturnType<typeof interview>>;
  let gatewayRun: Awaited<ReturnType<typeof interview>>;
  beforeAll(async () => {
    claudeRun = await interview("claude");
    gatewayRun = await interview("gateway");
  });

  it("runs live turns on the small model at low effort with an output cap, on both backends", () => {
    for (const { params } of claudeRun.calls) {
      expect(params.model).toBe("claude-haiku-5-5");
      expect(params.output_config).toEqual({ effort: "low" });
      expect(params.max_tokens).toBeLessThanOrEqual(2000);
    }
    for (const { params } of gatewayRun.calls) {
      expect(params.model).toBe("anthropic/claude-haiku-5.5");
      expect(params.reasoning).toBe("low");
      expect(params.maxOutputTokens).toBeLessThanOrEqual(2000);
      expect(params.maxRetries).toBe(1);
    }
  });

  it("keeps the Claude request's cached prefix intact from turn to turn", () => {
    const requests = claudeRun.calls.map(({ params }) => ({
      system: params.system as { text: string; cache_control?: unknown }[],
      messages: params.messages as { role: string; content: unknown }[],
    }));
    const stable = requests[0]!.system[0]!.text;
    // Long enough for the provider to cache, and byte-identical on every turn.
    expect(tokens(stable.length)).toBeGreaterThanOrEqual(MIN_CACHEABLE);
    for (const r of requests) {
      expect(r.system).toHaveLength(1);
      expect(r.system[0]).toMatchObject({ text: stable, cache_control: { type: "ephemeral" } });
      // The per-turn instruction comes last, after the cache marker on the newest transcript message, and never inside the cached system prompt.
      const last = r.messages.at(-1)!;
      expect(last.role).toBe("system");
      expect(marked(r.messages.at(-2)!.content)).toBe(true);
      expect(stable).not.toContain(textOf(last.content).slice(0, 80));
    }
    // The transcript only grows: each request's messages start with the previous request's transcript.
    for (let i = 1; i < requests.length; i++) {
      const before = requests[i - 1]!.messages.slice(0, -1).map((m) => `${m.role}:${textOf(m.content)}`);
      const after = requests[i]!.messages.map((m) => `${m.role}:${textOf(m.content)}`);
      expect(after.slice(0, before.length)).toEqual(before);
    }
  });

  it("stops reading the model once the guard has stopped, and speaks the same sentences", async () => {
    // A model that keeps talking after every reply. Its first extra sentence names the guide, which the guard rejects on every step, so all of it is dropped.
    const ramble = " The guide has more for us after this. I can also go over the next part in more detail if that would help, there is no rush at all.";
    for (const backend of ["claude", "gateway"] as const) {
      const offered = sdk.offered;
      const pulled = sdk.pulled;
      sdk.reply = (d) => reply(d) + ramble;
      const run = await interview(backend).finally(() => (sdk.reply = reply));
      const read = sdk.pulled - pulled;
      const sent = sdk.offered - offered;
      if (process.env.COST_REPORT) console.log(`${backend}: read ${read} of ${sent} streamed words when the model rambles`);
      expect(run.sentences.map((s) => s.v)).toEqual((backend === "claude" ? claudeRun : gatewayRun).sentences.map((s) => s.v));
      // The guard must read the first extra sentence (and the next word, to see that it ended) before it can reject it; the rest stays unread.
      const unreadable = chunks(ramble).length - chunks(" The guide has more for us after this. I").length;
      expect(read).toBeLessThanOrEqual(sent - run.calls.length * unreadable);
    }
  });

  it("logs one line of counts per finished reply, with no interview text in it", async () => {
    for (const backend of ["claude", "gateway"] as const) {
      const lines: string[] = [];
      const spy = vi.spyOn(console, "log").mockImplementation((l: unknown) => void lines.push(String(l)));
      const run = await interview(backend).finally(() => spy.mockRestore());
      await new Promise((r) => setTimeout(r, 0));
      spy.mockRestore();
      const turns = lines.filter((l) => l.includes('"scope":"llm.turn"'));
      expect(turns).toHaveLength(run.calls.length);
      for (const l of turns) {
        expect(JSON.parse(l)).toMatchObject({ model: run.calls[0]!.params.model, firstTextMs: expect.any(Number), totalMs: expect.any(Number) });
        expect(l).not.toMatch(/ledger|Ana|Backend Engineer/);
      }
      // The Claude API route has counts even for a reply the engine left early; the gateway only for a reply read to its end.
      const counted = turns.filter((l) => "input" in JSON.parse(l));
      if (backend === "claude") expect(counted).toHaveLength(turns.length);
      else expect(counted.length).toBeGreaterThan(turns.length / 2);
    }
  });

  it("measures how much of the spoken text is the same for every candidate of the job", async () => {
    // Another candidate, whose model words all differ: what both hear is the text the guide and the agency fix.
    sdk.reply = (d) => reply(d).replace(/([.?!])(\s|$)/g, " indeed$1$2");
    const other = await interview("claude", { name: "Budi Santoso" }).finally(() => (sdk.reply = reply));
    const left = new Map<string, number>();
    for (const s of other.sentences) left.set(s.v!, (left.get(s.v!) ?? 0) + 1);
    let shared = 0;
    for (const s of claudeRun.sentences) {
      const n = left.get(s.v!) ?? 0;
      if (n > 0) {
        shared += s.v!.length;
        left.set(s.v!, n - 1);
      }
    }
    const seen = new Set<string>();
    let repeated = 0;
    for (const s of claudeRun.sentences) {
      if (seen.has(s.v!)) repeated += s.v!.length;
      seen.add(s.v!);
    }
    const total = claudeRun.sentences.reduce((a, s) => a + s.v!.length, 0);
    // What the turn stream signs as shared, so /api/tts may reuse its audio.
    const kinds = claudeRun.sentences.map((s) => ({ text: s.v!, kind: readSentence(s.sig!, { candidateId: claudeRun.candidateId, seq: s.q!, n: s.n!, text: s.v! }) }));
    const signedShared = kinds.filter((k) => k.kind === "shared");
    const sharedChars = signedShared.reduce((a, k) => a + k.text.length, 0);
    if (process.env.COST_REPORT) {
      console.log(`TTS chars: ${total} total, ${shared} the same for another candidate (${Math.round((100 * shared) / total)}%), ${repeated} repeated within the interview`);
      const again = new Set<string>();
      const repeatedShared = signedShared.reduce((a, k) => (again.has(k.text) ? a + k.text.length : (again.add(k.text), a)), 0);
      console.log(`signed shared: ${sharedChars} chars (${Math.round((100 * sharedChars) / total)}%) in ${signedShared.length} of ${kinds.length} sentences, ${repeatedShared} of them repeats within the interview`);
    }
    expect(kinds.every((k) => k.kind !== null)).toBe(true);
    // Never words only this candidate hears: everything signed shared is also spoken to the other candidate.
    const otherTexts = new Set(other.sentences.map((s) => s.v!));
    for (const k of signedShared) expect(otherTexts.has(k.text)).toBe(true);
    // The guide's questions are shared; the name and the model's own words are not.
    const kindOf = (text: string) => kinds.find((k) => k.text === text)?.kind;
    expect(kindOf("Which part of your recent work are you most proud of, and why?")).toBe("shared");
    expect(kindOf("That brings us to the end of the interview.")).toBe("shared");
    expect(kindOf("Thank you, Ana.")).toBe("private");
    expect(kindOf("Mm-hm, so the ledger work took about five months.")).toBe("private");
    expect(sharedChars).toBeGreaterThan(shared / 2);
  });

  it("measures both text backends and prints the report when COST_REPORT=1", async () => {
    const claude = summarize(claudeRun);
    const gateway = summarize(gatewayRun);
    const slow = await interview("claude", { rttMs: 20 });
    const waits = slow.beforeModel.reduce((a, b) => a + b, 0) / slow.beforeModel.length;
    if (process.env.COST_REPORT) {
      const row = (s: ReturnType<typeof summarize>) =>
        `${s.backend.padEnd(8)} ${s.model.padEnd(28)} calls ${String(s.calls).padStart(3)}  input ${String(s.input).padStart(7)} (uncached ${String(s.uncached).padStart(6)}, read ${String(s.read).padStart(6)}, write ${String(s.write).padStart(6)})  output ${String(s.output).padStart(5)}  $${s.dollars.toFixed(4)}`;
      console.log(["", row(claude), row(gateway)].join("\n"));
      console.log(`first call: ${claude.perCall[0]!.total} tokens; last call: ${claude.perCall.at(-1)!.total} tokens; per-turn uncached (claude): ${claude.perCall.map((c) => c.uncached).join(" ")}`);
      console.log(`per-turn input (gateway): ${gateway.perCall.map((c) => c.total).join(" ")}`);
      console.log(`TTS: ${claude.sentences} sentences, ${claude.ttsChars} chars = $${(claude.ttsChars * ELEVEN_PER_CHAR).toFixed(4)} ElevenLabs Flash, $${(claude.ttsChars * OPENAI_TTS_PER_CHAR).toFixed(4)} openai/tts-1`);
      console.log(`database waits before the model call at 20 ms per statement: ${waits.toFixed(0)} ms average over ${slow.beforeModel.length} turns`);
    }
    expect(claude.calls).toBeGreaterThan(10);
    expect(gateway.calls).toBe(claude.calls);
  });
});
