// What one AI interview sends to the paid text and voice services, measured on a fixed 15-answer interview run through the real engine
// with the provider SDKs faked, so nothing leaves the process. Tokens are estimated as characters / 4, without thinking tokens.
//   COST_REPORT=1 pnpm exec vitest run tests/cost/interview-cost --silent=false
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@anthropic-ai/sdk", async () => (await import("./fake-provider")).fakeAnthropic());
vi.mock("ai", async (importOriginal) => ({ ...(await importOriginal<typeof import("ai")>()), ...(await import("./fake-provider")).fakeAi() }));

import { openDb, type Db } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { runTurn } from "@/lib/interview/engine";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite } from "@/lib/invite";
import { readSentence } from "@/lib/voice/sentence";
import { MIN_CACHEABLE, marked, summarize, textOf, tokens } from "./cost-model";
import { chunks, sdk } from "./fake-provider";
import { ANSWERS, JOB, reply } from "./fixture";

const ELEVEN_PER_CHAR = 0.04 / 1000;
const OPENAI_TTS_PER_CHAR = 0.015 / 1000;
const MIN = 60_000;

type Event = { t: string; v?: string; n?: number; q?: number; sig?: string };

async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let all = "";
  for (let r = await reader.read(); !r.done; r = await reader.read()) all += dec.decode(r.value);
  return all;
}

const parseEvents = (body: string): Event[] => body.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Event);

let db: Db;
let invites = 0;

/** Adds a fixed round trip to every database statement and returns a function that removes it. */
function slowDatabase(ms: number) {
  type Run = (...a: unknown[]) => Promise<unknown>;
  const client = (db as unknown as { $client: { execute: Run; batch: Run } }).$client;
  const original = { execute: client.execute, batch: client.batch };
  const delayed = (run: Run): Run => async (...a) => {
    await new Promise((r) => setTimeout(r, ms));
    return run.apply(client, a);
  };
  client.execute = delayed(original.execute);
  client.batch = delayed(original.batch);
  return () => Object.assign(client, original);
}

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
  const readCandidate = async () => (await db.select().from(candidates).where(eq(candidates.id, candidate.id)))[0]!;
  const turn = async (input: Parameters<typeof runTurn>[3]) => {
    await db.update(candidates).set({ startedAt: new Date(Date.now() - elapsed) }).where(eq(candidates.id, candidate.id));
    const row = await readCandidate();
    const [job] = await db.select().from(jobs).where(eq(jobs.id, "job-cost"));
    const calls = sdk.calls.length;
    const t0 = Date.now();
    const release = opts.rttMs ? slowDatabase(opts.rttMs) : null;
    const events = parseEvents(await drain(await runTurn(db, row, job!, input)));
    release?.();
    if (sdk.calls.length > calls) beforeModel.push(sdk.calls[calls]!.startedAt - t0);
    sentences.push(...events.filter((e) => e.t === "s"));
    return events;
  };
  await turn({ kind: "continue" });
  for (const text of ANSWERS) {
    elapsed += 2 * MIN + 7_000;
    if ((await readCandidate()).status !== "started") break;
    const end = (await turn({ kind: "answer", text, source: "voice" })).find((e) => e.t === "end") as { state?: { done?: boolean } } | undefined;
    if (end?.state?.done) break;
  }
  return { candidateId: candidate.id, calls: sdk.calls.slice(firstCall), sentences, beforeModel };
}

beforeAll(async () => {
  process.env.SESSION_SECRET = "interview-cost-test-secret-0123456789abcdef";
  process.env.ALLOW_DEMO_MODE = "true";
  for (const key of ["ELEVENLABS_API_KEY", "VERCEL_OIDC_TOKEN", "CLAUDE_INTERVIEW_MODEL", "GATEWAY_INTERVIEW_MODEL"]) delete process.env[key];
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
    expect(tokens(stable.length)).toBeGreaterThanOrEqual(MIN_CACHEABLE);
    for (const r of requests) {
      expect(r.system).toHaveLength(1);
      expect(r.system[0]).toMatchObject({ text: stable, cache_control: { type: "ephemeral" } });
      const last = r.messages.at(-1)!;
      expect(last.role).toBe("system");
      expect(marked(r.messages.at(-2)!.content)).toBe(true);
      expect(stable).not.toContain(textOf(last.content).slice(0, 80));
    }
    for (let i = 1; i < requests.length; i++) {
      const before = requests[i - 1]!.messages.slice(0, -1).map((m) => `${m.role}:${textOf(m.content)}`);
      const after = requests[i]!.messages.map((m) => `${m.role}:${textOf(m.content)}`);
      expect(after.slice(0, before.length)).toEqual(before);
    }
  });

  it("stops reading the model once the guard has stopped, and speaks the same sentences", async () => {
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
      const counted = turns.filter((l) => "input" in JSON.parse(l));
      if (backend === "claude") expect(counted).toHaveLength(turns.length);
      else expect(counted.length).toBeGreaterThan(turns.length / 2);
    }
  });

  it("measures how much of the spoken text is the same for every candidate of the job", async () => {
    sdk.reply = (d) => reply(d).replace(/([.?!])(\s|$)/g, " indeed$1$2");
    const other = await interview("claude", { name: "Budi Santoso" }).finally(() => (sdk.reply = reply));
    const left = new Map<string, number>();
    for (const s of other.sentences) left.set(s.v!, (left.get(s.v!) ?? 0) + 1);
    let shared = 0;
    for (const s of claudeRun.sentences) {
      const n = left.get(s.v!) ?? 0;
      if (n === 0) continue;
      shared += s.v!.length;
      left.set(s.v!, n - 1);
    }
    const seen = new Set<string>();
    let repeated = 0;
    for (const s of claudeRun.sentences) {
      if (seen.has(s.v!)) repeated += s.v!.length;
      seen.add(s.v!);
    }
    const total = claudeRun.sentences.reduce((a, s) => a + s.v!.length, 0);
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
    const otherTexts = new Set(other.sentences.map((s) => s.v!));
    for (const k of signedShared) expect(otherTexts.has(k.text)).toBe(true);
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
