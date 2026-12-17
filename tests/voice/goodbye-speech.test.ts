// /api/tts speaks the goodbye, which the browser requests only after the engine has marked the interview complete.
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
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
vi.mock("@/lib/llm", async () =>
  (await import("../helpers/fake-llm")).fakeLlm(async function* () {
    yield "[[stay]] Thanks.";
  }),
);

import type { Db } from "@/lib/db";
import { candidates, jobs, settings, turns } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { runTurn } from "@/lib/interview/engine";
import { closingLine } from "@/lib/interview/fixed-lines";
import { initialState, type InterviewState } from "@/lib/interview/state";
import { CANDIDATE_COOKIE, consumeInvite, createInvite, sessionCookieValue } from "@/lib/invite";
import { squashSentence } from "@/lib/voice/sentence";
import { publishedJob } from "../helpers/interview";
import { jar } from "../helpers/next-request";
import { openRouteDb, postTts } from "./tts-route";

type Sentence = { t: "s"; v: string; n: number; q: number; sig?: string };
const job = { title: "Backend Engineer", description: "Build services.", seniority: "Senior", lengthMinutes: 45 };
let db: Db;

const tts = (s: Sentence) => postTts({ text: s.v, seq: s.q, n: s.n, sig: s.sig });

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
  const { token } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: `sam${Math.random()}@example.com`, ttlDays: 7 });
  const started = await consumeInvite(db, token, { state, now: new Date(Date.now() - 60_000) });
  if (!started.ok) throw new Error("could not start");
  const { candidate } = started;
  await db.insert(turns).values({ candidateId: candidate.id, seq: 1, role: "interviewer", roundId: guide.rounds[last]!.id, text: guide.rounds[last]!.questions[0]!, tMs: 0 });
  jar.set(CANDIDATE_COOKIE, sessionCookieValue(candidate.id, started.sessionKey));
  const jobRow = (await db.select().from(jobs).where(eq(jobs.id, "job1")))[0]!;
  return { candidate, jobRow };
}

beforeAll(async () => {
  process.env.SESSION_SECRET = "goodbye-speech-secret-0123456789abcdef";
  process.env.AI_GATEWAY_API_KEY = "test-not-a-real-key";
  db = await openRouteDb();
  await db.insert(jobs).values(publishedJob("job1", job, new Date()));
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
    expect(first!.q).toBe(1);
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
