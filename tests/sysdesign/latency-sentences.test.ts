// The turn stream carries a signed sentence event {"t":"s","n","q","v","sig"} as each sentence completes, before the reply is saved.
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

const llm = vi.hoisted(() => ({ first: "", rest: "", gate: null as Promise<void> | null }));
vi.mock("@/lib/llm", async () =>
  (await import("../helpers/fake-llm")).fakeLlm(async function* () {
    yield llm.first;
    if (llm.gate) await llm.gate;
    if (llm.rest) yield llm.rest;
  }),
);

import { openDb, type Db } from "@/lib/db";
import { jobs, turns } from "@/lib/db/schema";
import { runTurn } from "@/lib/interview/engine";
import { squashSentence, verifySentence } from "@/lib/voice/sentence";
import { publishedJob, startInterview } from "../helpers/interview";

type Ev = { t: string; v?: string; n?: number; q?: number; sig?: string; seq?: number };
const job = { title: "Senior Frontend Engineer", description: "We build a design system in React and TypeScript.", seniority: "Senior", lengthMinutes: 45 };
let db: Db;

beforeAll(async () => {
  process.env.SESSION_SECRET = "latency-sentences-secret-0123456789abcdef";
  process.env.ANTHROPIC_API_KEY = "test-not-a-real-key";
  db = await openDb(":memory:");
  await db.insert(jobs).values(publishedJob("job1", job, new Date()));
});

const job1 = async () => (await db.select().from(jobs).where(eq(jobs.id, "job1")))[0]!;

/** Reads the newline-delimited JSON events of a turn stream, calling `onEvent` as each one arrives. */
const readAll = async (stream: ReadableStream<Uint8Array>, onEvent?: (e: Ev) => void) => {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const out: Ev[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const raw = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!raw.trim()) continue;
      const e = JSON.parse(raw) as Ev;
      out.push(e);
      onEvent?.(e);
    }
  }
  return out;
};

describe("signed sentence events", () => {
  it("emits each sentence signed, and sentence 1 before the model has finished", async () => {
    const candidate = await startInterview(db);
    let release!: () => void;
    llm.gate = new Promise<void>((r) => (release = r));
    llm.first = "Hello Sam, welcome. I am Anna, an AI interviewer. ";
    llm.rest = "Shall we begin?";
    const seen: string[] = [];
    let firstSentenceBeforeRelease = false;
    let released = false;
    const stream = await runTurn(db, candidate, await job1(), { kind: "continue" });
    const events = await readAll(stream, (e) => {
      seen.push(e.t);
      if (e.t === "s" && !released && e.n === 0) {
        firstSentenceBeforeRelease = true;
        released = true;
        release();
      }
    });
    llm.gate = null;
    expect(firstSentenceBeforeRelease).toBe(true);
    const sentences = events.filter((e) => e.t === "s");
    expect(sentences.length).toBeGreaterThanOrEqual(2);
    const end = events.find((e) => e.t === "end")!;
    expect(sentences.every((s) => s.q === end.seq)).toBe(true);
    expect(sentences.map((s) => s.n)).toEqual(sentences.map((_, i) => i));
    for (const s of sentences) expect(verifySentence(s.sig!, { candidateId: candidate.id, seq: s.q!, n: s.n!, text: s.v! })).toBe(true);
    const [saved] = await db.select().from(turns).where(eq(turns.candidateId, candidate.id));
    expect(squashSentence(sentences.map((s) => s.v).join(" "))).toBe(squashSentence(saved!.text));
    expect(seen.indexOf("end")).toBeGreaterThan(seen.lastIndexOf("s"));
  });

  it("replays signed sentences when the last interviewer turn is replayed (reload)", async () => {
    const candidate = await startInterview(db);
    llm.gate = null;
    llm.first = "Welcome back, Sam. Ready when you are.";
    llm.rest = "";
    const jobRow = await job1();
    await readAll(await runTurn(db, candidate, jobRow, { kind: "continue" }));
    const replay = await readAll(await runTurn(db, candidate, jobRow, { kind: "continue" }));
    const s = replay.filter((e) => e.t === "s");
    expect(s.length).toBeGreaterThanOrEqual(1);
    const end = replay.find((e) => e.t === "end")!;
    for (const e of s) expect(verifySentence(e.sig!, { candidateId: candidate.id, seq: end.seq!, n: e.n!, text: e.v! })).toBe(true);
  });
});
