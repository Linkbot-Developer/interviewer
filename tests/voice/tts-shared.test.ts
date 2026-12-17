// /api/tts voices a sentence signed as shared once per server and reuses it; a private sentence is voiced every time.
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
const voiced = vi.hoisted(() => ({ texts: [] as string[], failNext: false }));
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateSpeech: vi.fn(async (o: { text: string; language: string }) => {
      voiced.texts.push(o.text);
      await new Promise((r) => setTimeout(r, 5));
      if (voiced.failNext) {
        voiced.failNext = false;
        throw new Error("provider unavailable");
      }
      return { audio: { uint8Array: new TextEncoder().encode(`${o.language}:${o.text}`), mediaType: "audio/mpeg" } };
    }),
  };
});

import type { Db } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { initialState } from "@/lib/interview/state";
import { CANDIDATE_COOKIE, consumeInvite, createInvite, sessionCookieValue } from "@/lib/invite";
import { readSentence, signSentence, verifySentence } from "@/lib/voice/sentence";
import { publishedJob } from "../helpers/interview";
import { jar } from "../helpers/next-request";
import { openRouteDb, postTts } from "./tts-route";

let db: Db;
const people: { id: string; cookie: string }[] = [];
const t0 = new Date();
const jobIn = { title: "Backend Engineer", description: "Build services.", seniority: "Senior", lengthMinutes: 15 };

/** Posts one sentence as candidate `who`, signed for that candidate the way the turn stream signs it. */
async function speak(who: number, text: string, opts: { shared: boolean; seq?: number }) {
  jar.set(CANDIDATE_COOKIE, people[who]!.cookie);
  const claim = { candidateId: people[who]!.id, seq: opts.seq ?? 1, n: 0, text };
  const res = await postTts({ text, seq: claim.seq, n: 0, sig: signSentence({ ...claim, shared: opts.shared }) });
  return { status: res.status, body: res.status === 200 ? new TextDecoder().decode(await res.arrayBuffer()) : null };
}
const charged = async (who: number) => (await db.select({ c: candidates.ttsChars }).from(candidates).where(eq(candidates.id, people[who]!.id)))[0]!.c;

beforeAll(async () => {
  process.env.SESSION_SECRET = "tts-shared-test-secret-0123456789abcdef";
  process.env.AI_GATEWAY_API_KEY = "test-not-a-real-key";
  delete process.env.ELEVENLABS_API_KEY;
  db = await openRouteDb();
  await db.insert(jobs).values(publishedJob("job1", jobIn, t0));
  for (const [name, email] of [["Sam Lee", "sam@example.com"], ["Rina Wati", "rina@example.com"]] as const) {
    const { candidate, token } = await createInvite(db, { jobId: "job1", name, email, ttlDays: 7, now: t0 });
    const started = await consumeInvite(db, token, { state: initialState(), now: t0 });
    if (!started.ok) throw new Error("could not start");
    people.push({ id: candidate.id, cookie: sessionCookieValue(candidate.id, started.sessionKey) });
  }
});

describe("sentence signatures carry whether the words are shared", () => {
  it("reads back the kind they were signed with, and nothing for other words", () => {
    const claim = { candidateId: "c1", seq: 2, n: 1, text: "Tell me about a project that went wrong." };
    expect(readSentence(signSentence(claim)!, claim)).toBe("private");
    expect(readSentence(signSentence({ ...claim, shared: true })!, claim)).toBe("shared");
    expect(readSentence(signSentence({ ...claim, shared: true })!, { ...claim, text: "Tell me about you." })).toBeNull();
    expect(readSentence(signSentence({ ...claim, shared: true })!, { ...claim, candidateId: "c2" })).toBeNull();
    expect(verifySentence(signSentence(claim)!, claim)).toBe(true);
    expect(verifySentence(signSentence({ ...claim, shared: true })!, claim)).toBe(true);
  });
});

describe("/api/tts reuses the audio of shared sentences only", () => {
  it("voices a shared sentence once for two candidates, and charges both interviews", async () => {
    const text = "What did you build, and what choices did you make between different options?";
    voiced.texts = [];
    const [a0, b0] = [await charged(0), await charged(1)];
    const first = await speak(0, text, { shared: true });
    const second = await speak(1, text, { shared: true });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body).toBe(first.body);
    expect(voiced.texts).toEqual([text]);
    expect([(await charged(0)) - a0, (await charged(1)) - b0]).toEqual([text.length, text.length]);
  });

  it("voices requests that arrive together once", async () => {
    const text = "How do you decide that something you built is ready to release?";
    voiced.texts = [];
    const results = await Promise.all([speak(0, text, { shared: true, seq: 3 }), speak(0, text, { shared: true, seq: 4 })]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(voiced.texts).toEqual([text]);
  });

  it("voices a private sentence every time, even when the words are the same", async () => {
    const text = "Got it, so the ledger work took about five months.";
    voiced.texts = [];
    await speak(0, text, { shared: false });
    await speak(1, text, { shared: false });
    await speak(0, text, { shared: false, seq: 5 });
    expect(voiced.texts).toEqual([text, text, text]);
  });

  it("does not keep a failed voicing", async () => {
    const text = "Tell me about a time you disagreed with a teammate.";
    voiced.texts = [];
    voiced.failNext = true;
    expect((await speak(0, text, { shared: true, seq: 7 })).status).toBe(502);
    expect((await speak(1, text, { shared: true, seq: 7 })).status).toBe(200);
    expect((await speak(0, text, { shared: true, seq: 8 })).status).toBe(200);
    expect(voiced.texts).toEqual([text, text]);
  });
});
