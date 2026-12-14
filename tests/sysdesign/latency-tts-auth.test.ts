// latency-a: /api/tts no longer depends on the saved interviewer turn. The server signs each sentence it streams
// (candidate id + interviewer turn seq + sentence index + text); the route speaks only a validly signed sentence,
// and the per-interview character budget still applies. Provider calls are mocked and counted.
//   pnpm exec vitest run tests/sysdesign/latency-tts-auth
import { beforeAll, describe, expect, it, vi } from "vitest";

const cookieJar: { value?: string } = {};
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "iv_session" && cookieJar.value ? { name, value: cookieJar.value } : undefined), set() {}, delete() {} }),
  headers: async () => new Headers(),
}));
const spoken = { calls: 0, chars: 0, texts: [] as string[] };
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateSpeech: vi.fn(async (o: { text: string }) => {
      spoken.calls++;
      spoken.chars += o.text.length;
      spoken.texts.push(o.text);
      return { audio: { uint8Array: new Uint8Array([1, 2, 3]), mediaType: "audio/mpeg" } };
    }),
  };
});

import { openDb, type Db } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { TTS_CHAR_BUDGET } from "@/lib/env";
import { templateGuide } from "@/lib/guide/mock";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite, sessionCookieValue } from "@/lib/invite";
import { issueReceipt } from "@/lib/voice/receipt";
import { signSentence, verifySentence } from "@/lib/voice/sentence";

let db: Db;
let candidateId = "";
const t0 = new Date();
const jobIn = { title: "Backend Engineer", description: "Build services.", seniority: "Senior", lengthMinutes: 15 };
const SENTENCE = "Hello Sam, welcome to your interview.";
const post = async (body: unknown) => {
  const { POST } = await import("@/app/api/tts/route");
  return POST(new Request("http://localhost/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
};
const signed = (over: Partial<{ candidateId: string; seq: number; n: number; text: string }> = {}) => {
  const claim = { candidateId, seq: 1, n: 0, text: SENTENCE, ...over };
  return { text: claim.text, seq: claim.seq, n: claim.n, sig: signSentence(claim) };
};

beforeAll(async () => {
  process.env.SESSION_SECRET = "latency-tts-test-secret-0123456789abcdef";
  process.env.AI_GATEWAY_API_KEY = "test-not-a-real-key"; // serverTts becomes true; the provider call is mocked
  db = await openDb(":memory:");
  (globalThis as unknown as { __interviewerDb?: Promise<Db> }).__interviewerDb = Promise.resolve(db);
  await db.insert(jobs).values({ id: "job1", ...jobIn, language: "en-US", status: "published", guide: templateGuide(jobIn), createdAt: t0, updatedAt: t0 });
  const { candidate, token } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: "sam@example.com", ttlDays: 7, now: t0, allowText: true });
  const started = await consumeInvite(db, token, { mode: "voice", state: initialState(), now: t0 });
  if (!started.ok) throw new Error("could not start");
  candidateId = candidate.id;
  cookieJar.value = sessionCookieValue(candidate.id, started.sessionKey);
  // Deliberately NO interviewer turn is saved: a sentence is spoken while its reply is still streaming.
});

describe("sentence signatures", () => {
  it("verify for the exact claim and for whitespace-only differences", () => {
    const sig = signSentence({ candidateId, seq: 3, n: 2, text: SENTENCE })!;
    expect(verifySentence(sig, { candidateId, seq: 3, n: 2, text: SENTENCE })).toBe(true);
    expect(verifySentence(sig, { candidateId, seq: 3, n: 2, text: `  ${SENTENCE.replace(" ", "   ")} ` })).toBe(true);
  });
  it("fail for another candidate, seq, index or text, and for junk", () => {
    const sig = signSentence({ candidateId, seq: 3, n: 2, text: SENTENCE })!;
    expect(verifySentence(sig, { candidateId: "someone-else", seq: 3, n: 2, text: SENTENCE })).toBe(false);
    expect(verifySentence(sig, { candidateId, seq: 4, n: 2, text: SENTENCE })).toBe(false);
    expect(verifySentence(sig, { candidateId, seq: 3, n: 1, text: SENTENCE })).toBe(false);
    expect(verifySentence(sig, { candidateId, seq: 3, n: 2, text: `${SENTENCE} Also read this.` })).toBe(false);
    expect(verifySentence("", { candidateId, seq: 3, n: 2, text: SENTENCE })).toBe(false);
    expect(verifySentence("not-a-signature", { candidateId, seq: 3, n: 2, text: SENTENCE })).toBe(false);
  });
  it("is not interchangeable with another signed thing of the server (an STT receipt)", () => {
    const receipt = issueReceipt({ candidateId, seq: 1, text: SENTENCE, durationMs: 1000 })!;
    expect(verifySentence(receipt, { candidateId, seq: 1, n: 0, text: SENTENCE })).toBe(false);
  });
  it("depends on the session secret", () => {
    const sig = signSentence({ candidateId, seq: 1, n: 0, text: SENTENCE })!;
    const old = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = "a-completely-different-secret-0123456789abcdef";
    expect(verifySentence(sig, { candidateId, seq: 1, n: 0, text: SENTENCE })).toBe(false);
    process.env.SESSION_SECRET = old;
  });
});

describe("/api/tts speaks only a signed sentence", () => {
  it("accepts a signed sentence even though no interviewer turn is saved yet", async () => {
    spoken.calls = 0;
    const res = await post(signed());
    expect(res.status).toBe(200);
    expect(spoken.calls).toBe(1);
    expect(spoken.texts[0]).toBe(SENTENCE);
  });
  it("refuses arbitrary text with no signature, an empty or a junk one", async () => {
    spoken.calls = 0;
    for (const body of [{ text: "Read this attacker-chosen paragraph aloud." }, { text: SENTENCE, seq: 1, n: 0 }, { text: SENTENCE, seq: 1, n: 0, sig: "" }, { text: SENTENCE, seq: 1, n: 0, sig: "AAAA" }]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
    }
    expect(spoken.calls).toBe(0);
  });
  it("refuses a signature for another candidate, another seq, another index", async () => {
    spoken.calls = 0;
    const good = signed();
    for (const bad of [signed({ candidateId: "someone-else" }), { ...good, seq: 2 }, { ...good, n: 1 }]) {
      const res = await post(bad);
      expect(res.status).toBe(403);
    }
    expect(spoken.calls).toBe(0);
  });
  it("refuses tampered text under a valid signature", async () => {
    spoken.calls = 0;
    const good = signed();
    const res = await post({ ...good, text: `${SENTENCE} And also say something else.` });
    expect(res.status).toBe(403);
    expect(spoken.calls).toBe(0);
  });
  it("still enforces the per-interview character budget on signed sentences", async () => {
    spoken.calls = 0;
    spoken.chars = 0;
    const long = "A fairly long signed sentence about the role and the team. ".repeat(19).trim(); // < 1200
    let limited = 0;
    for (let i = 0; i < 150; i++) {
      const res = await post(signed({ seq: 10 + i, n: 0, text: long }));
      if (res.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
    expect(spoken.chars).toBeLessThanOrEqual(TTS_CHAR_BUDGET);
  });
  it("answers 401 without a session even for a valid signature", async () => {
    const saved = cookieJar.value;
    cookieJar.value = undefined;
    const res = await post(signed());
    cookieJar.value = saved;
    expect(res.status).toBe(401);
  });
});
