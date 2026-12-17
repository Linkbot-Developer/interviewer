// The goodbye is spoken. The engine marks the interview complete as soon as it saves the closing line, and the browser asks
// /api/tts for each sentence only as the turn stream delivers it, so every request for the goodbye arrives after completion.
//   pnpm exec vitest run tests/voice/goodbye-speech
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar: { value?: string } = {};
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "iv_session" && cookieJar.value ? { name, value: cookieJar.value } : undefined), set() {}, delete() {} }),
  headers: async () => new Headers(),
}));
const spoken = vi.hoisted(() => ({ texts: [] as string[] }));
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateSpeech: vi.fn(async (o: { text: string }) => {
      spoken.texts.push(o.text);
      return { audio: { uint8Array: new Uint8Array([1, 2, 3]), mediaType: "audio/mpeg" } };
    }),
  };
});
vi.mock("@/lib/llm", () => {
  class LlmUnavailable extends Error {
    constructor(public reason: string) {
      super(reason);
    }
  }
  return {
    LlmUnavailable,
    generateStructured: vi.fn(async () => {
      throw new LlmUnavailable("not_configured");
    }),
    streamReply: async function* () {
      yield "[[stay]] Thanks.";
    },
  };
});

import { openDb, type Db } from "@/lib/db";
import { candidates, jobs, settings, turns } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { runTurn } from "@/lib/interview/engine";
import { closingLine } from "@/lib/interview/prompt";
import { initialState, type InterviewState } from "@/lib/interview/state";
import { consumeInvite, createInvite, sessionCookieValue } from "@/lib/invite";
import { squashSentence } from "@/lib/voice/sentence";

type Sentence = { t: "s"; v: string; n: number; q: number; sig?: string };
const job = { title: "Backend Engineer", description: "Build services.", seniority: "Senior", lengthMinutes: 45 };
let db: Db;

const tts = async (s: Sentence) => {
  const { POST } = await import("@/app/api/tts/route");
  return POST(new Request("http://localhost/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: s.v, seq: s.q, n: s.n, sig: s.sig }) }));
};

async function sentencesOf(stream: ReadableStream<Uint8Array>): Promise<Sentence[]> {
  const text = await new Response(stream).text();
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as { t: string })
    .filter((e): e is Sentence => e.t === "s");
}

/** A candidate in the last round who has just answered its last question: the next interviewer turn is the goodbye. */
async function atTheEnd() {
  const guide = templateGuide(job);
  const last = guide.rounds.length - 1;
  const state: InterviewState = { ...initialState(), roundIndex: last, askedInRound: 1, seedIndex: 1 };
  const { candidate, token } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: `sam${Math.random()}@example.com`, ttlDays: 7 });
  const started = await consumeInvite(db, token, { state, now: new Date(Date.now() - 60_000) });
  if (!started.ok) throw new Error("could not start");
  await db.insert(turns).values({ candidateId: candidate.id, seq: 1, role: "interviewer", roundId: guide.rounds[last]!.id, text: guide.rounds[last]!.questions[0]!, tMs: 0 });
  cookieJar.value = sessionCookieValue(candidate.id, started.sessionKey);
  const jobRow = (await db.select().from(jobs).where(eq(jobs.id, "job1")))[0]!;
  return { candidate: started.candidate, jobRow };
}

beforeAll(async () => {
  process.env.SESSION_SECRET = "goodbye-speech-secret-0123456789abcdef";
  process.env.AI_GATEWAY_API_KEY = "test-not-a-real-key"; // server speech on; the provider and the model are mocked
  db = await openDb(":memory:");
  (globalThis as unknown as { __interviewerDb?: Promise<Db> }).__interviewerDb = Promise.resolve(db); // the route's getDb()
  const now = new Date();
  await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: templateGuide(job), createdAt: now, updatedAt: now });
});
beforeEach(() => {
  spoken.texts = [];
});

describe("the closing turn", () => {
  it("streams the goodbye as signed sentences, and /api/tts speaks every one after the interview is complete", async () => {
    const { candidate, jobRow } = await atTheEnd();
    const sentences = await sentencesOf(await runTurn(db, candidate, jobRow, { kind: "answer", text: "No, nothing to add.", source: "voice", replyTo: 1 }));
    const [row] = await db.select().from(candidates).where(eq(candidates.id, candidate.id));
    expect(row!.status).toBe("completed");
    const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
    expect(squashSentence(sentences.map((s) => s.v).join(" "))).toBe(squashSentence(closingLine("Sam", cfg?.agencyName ?? "the agency")));
    expect(sentences.every((s) => s.sig)).toBe(true);

    const statuses = [];
    for (const s of sentences) statuses.push((await tts(s)).status);
    expect(statuses).toEqual(sentences.map(() => 200));
    expect(spoken.texts).toEqual(sentences.map((s) => s.v));
  });

  it("after the interview is complete, speaks nothing but the goodbye", async () => {
    const { candidate, jobRow } = await atTheEnd();
    const [first] = await sentencesOf(await runTurn(db, candidate, jobRow, { kind: "continue" }));
    expect(first!.q).toBe(1); // the question before the goodbye, replayed and signed
    await sentencesOf(await runTurn(db, candidate, jobRow, { kind: "answer", text: "No, nothing to add.", source: "voice", replyTo: 1 }));
    expect((await tts(first!)).status).toBe(401);
    expect(spoken.texts).toEqual([]);
  });

  it("speaks nothing once the candidate ended the interview themselves", async () => {
    const { candidate, jobRow } = await atTheEnd();
    const [question] = await sentencesOf(await runTurn(db, candidate, jobRow, { kind: "continue" }));
    await db.update(candidates).set({ status: "completed", endedReason: "candidate_ended", completedAt: new Date() }).where(eq(candidates.id, candidate.id));
    expect((await tts(question!)).status).toBe(401);
    expect(spoken.texts).toEqual([]);
  });
});
