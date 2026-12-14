// Attack list item 4: a candidate-authenticated caller using /api/tts and /api/stt as a free speech service.
// The provider calls (`ai`) are mocked and counted; the route handlers run in-process with a real
// in-memory database and a real candidate session. Invariants are stated as ceilings, not as the
// implementation's current numbers.
//   npx vitest run tests/security/cost-abuse.test.ts
import { beforeAll, describe, expect, it, vi } from "vitest";

const cookieJar: { value?: string } = {};
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "iv_session" && cookieJar.value ? { name, value: cookieJar.value } : undefined), set() {}, delete() {} }),
  headers: async () => new Headers(),
}));
const spoken = { calls: 0, chars: 0 };
const heard = { calls: 0 };
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateSpeech: vi.fn(async (o: { text: string }) => { spoken.calls++; spoken.chars += o.text.length; return { audio: { uint8Array: new Uint8Array([1, 2, 3]), mediaType: "audio/mpeg" } }; }),
    transcribe: vi.fn(async () => { heard.calls++; return { text: "hello" }; }),
  };
});

import { openDb, type Db } from "@/lib/db";
import { jobs, turns } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite, sessionCookieValue } from "@/lib/invite";
import { signSentence } from "@/lib/voice/sentence";

let db: Db;
let candidateId = "";
const t0 = new Date();
const jobIn = { title: "Backend Engineer", description: "Build services.", seniority: "Senior", lengthMinutes: 15 };
const LONG = "The quick brown fox explains our deployment process in considerable detail. ".repeat(16).slice(0, 1190); // < 1200

beforeAll(async () => {
  process.env.SESSION_SECRET = "cost-abuse-test-secret-0123456789abcdef"; // sentences can only be signed with a usable secret
  process.env.AI_GATEWAY_API_KEY = "test-not-a-real-key"; // capabilities().serverTts/serverStt become true; provider calls are mocked
  db = await openDb(":memory:");
  (globalThis as unknown as { __interviewerDb?: Promise<Db> }).__interviewerDb = Promise.resolve(db);
  await db.insert(jobs).values({ id: "job1", ...jobIn, language: "en-US", status: "published", guide: templateGuide(jobIn), createdAt: t0, updatedAt: t0 });
  const { candidate, token } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: "sam@example.com", ttlDays: 7, now: t0, allowText: true });
  const started = await consumeInvite(db, token, { mode: "voice", state: initialState(), now: t0 });
  if (!started.ok) throw new Error("could not start");
  candidateId = candidate.id;
  cookieJar.value = sessionCookieValue(candidate.id, started.sessionKey);
  await db.insert(turns).values({ candidateId, seq: 1, role: "interviewer", roundId: "r", text: LONG, tMs: 0 });
});

const jsonReq = (body: unknown) => new Request("http://localhost/api/tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("/api/tts is not a general-purpose speech service (CWE-770, LLM10)", () => {
  it("does not synthesise text the interviewer never said", async () => {
    const { POST } = await import("@/app/api/tts/route");
    spoken.calls = 0;
    // Even with a well-formed request (turn, index and a signature) the text must be one the server signed.
    const res = await POST(jsonReq({ text: "Read this attacker-chosen paragraph aloud in a natural voice, please.", seq: 1, n: 0, sig: "forged-signature" }));
    expect(spoken.calls, `status ${res.status}; arbitrary text reached the paid TTS provider`).toBe(0);
  });

  it("caps the total characters one interview can synthesise (150 calls x ~1,190 chars attempted)", async () => {
    const { POST } = await import("@/app/api/tts/route");
    spoken.calls = 0; spoken.chars = 0;
    // Each request carries a signature the server really issued, so only the character budget can stop them.
    for (let i = 0; i < 150; i++) {
      const sig = signSentence({ candidateId, seq: 1, n: i, text: LONG });
      expect(sig, "a signature must be issued so this test exercises the budget").toBeTruthy();
      await POST(jsonReq({ text: LONG, seq: 1, n: i, sig }));
    }
    expect(spoken.chars, "the signed sentences must reach the provider until the budget stops them").toBeGreaterThan(0);
    expect(spoken.chars, `synthesised ${spoken.chars} characters from one session`).toBeLessThanOrEqual(100_000);
  });
});

describe("/api/stt is bounded in bytes and in calls", () => {
  it("stops reading a 40 MB upload once the 8 MB limit is passed (does not buffer it all)", async () => {
    const { POST } = await import("@/app/api/stt/route");
    let pulled = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const body = new ReadableStream<Uint8Array>({ pull(c) { if (pulled >= 40) return c.close(); pulled++; c.enqueue(chunk); } });
    const res = await POST(new Request("http://localhost/api/stt", { method: "POST", body, duplex: "half" } as RequestInit));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(pulled, `the handler pulled ${pulled} MB of a 40 MB body before answering ${res.status}`).toBeLessThanOrEqual(16);
  });

  it("caps the number of transcriptions one interview can run (300 calls attempted)", async () => {
    const { POST } = await import("@/app/api/stt/route");
    heard.calls = 0;
    for (let i = 0; i < 300; i++) await POST(new Request("http://localhost/api/stt", { method: "POST", body: new Uint8Array(2048) }));
    expect(heard.calls, `${heard.calls} provider transcriptions from one session`).toBeLessThanOrEqual(200);
  });
});
