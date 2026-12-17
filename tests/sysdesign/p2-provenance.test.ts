// p2-provenance: the server, not the browser, decides whether an answer was server-transcribed.
// Route handlers run in-process against a real in-memory database and a real candidate session;
// only the speech provider (`ai`.transcribe) and the recruiter login are replaced.
//   npx vitest run tests/sysdesign/p2-provenance.test.ts
import { and, asc, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar: { value?: string } = {};
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "iv_session" && cookieJar.value ? { name, value: cookieJar.value } : undefined), set() {}, delete() {} }),
  headers: async () => new Headers(),
}));
const provider = { text: "  I led the payments migration.  ", durationInSeconds: 12.34 as number | undefined, calls: 0 };
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    transcribe: vi.fn(async () => {
      provider.calls++;
      return { text: provider.text, durationInSeconds: provider.durationInSeconds };
    }),
  };
});
vi.mock("@/lib/auth", () => ({ getRecruiter: async () => ({ email: "qa@example.com", sessionId: "s" }) }));

import { openDb, type Db } from "@/lib/db";
import { candidates, jobs, turns } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite, sessionCookieValue } from "@/lib/invite";
import { RECEIPT_TTL_MS, issueReceipt, verifyReceipt } from "@/lib/voice/receipt";

const SECRET = "provenance-test-secret-0123456789abcdef";
let db: Db;
const t0 = new Date();
const jobIn = { title: "Backend Engineer", description: "Build services.", seniority: "Senior", lengthMinutes: 15 };
const guideRound = () => templateGuide(jobIn).rounds[0]!.id;

/** A started candidate whose interviewer has asked question seq 1. */
async function candidateAsked() {
  const { candidate, token } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: `sam${Math.random()}@example.com`, ttlDays: 7, now: t0 });
  const started = await consumeInvite(db, token, { state: initialState(), now: t0 });
  if (!started.ok) throw new Error("could not start");
  await db.insert(turns).values({ candidateId: candidate.id, seq: 1, role: "interviewer", roundId: guideRound(), text: "Tell me about a hard project.", tMs: 0 });
  cookieJar.value = sessionCookieValue(candidate.id, started.sessionKey);
  return { id: candidate.id };
}

const post = async (path: string, init: RequestInit) => {
  const route = path.startsWith("/api/stt") ? await import("@/app/api/stt/route") : await import("@/app/api/interview/turn/route");
  return route.POST(new Request(`http://localhost${path}`, { method: "POST", ...init }));
};
const stt = (query = "", bytes = 2048) => post(`/api/stt${query}`, { body: new Uint8Array(bytes), headers: { "content-type": "audio/webm" } });
const turn = async (body: Record<string, unknown>) => {
  const res = await post("/api/interview/turn", { body: JSON.stringify({ kind: "answer", ...body }), headers: { "content-type": "application/json" } });
  if (res.ok) await res.text(); // read to the end so the turn is saved
  return res;
};
const candidateTurns = (id: string) => db.select().from(turns).where(and(eq(turns.candidateId, id), eq(turns.role, "candidate"))).orderBy(asc(turns.seq));
const allTurns = (id: string) => db.select().from(turns).where(eq(turns.candidateId, id)).orderBy(asc(turns.seq));
const heard = async (query = "?replyTo=1") => (await (await stt(query)).json()) as { text: string; receipt: string | null };

beforeAll(async () => {
  process.env.AI_GATEWAY_API_KEY = "test-not-a-real-key"; // capabilities().serverStt true; the provider call is mocked
  delete process.env.ANTHROPIC_API_KEY; // the scripted interviewer answers, no model call
  process.env.SESSION_SECRET = SECRET;
  db = await openDb(":memory:");
  (globalThis as unknown as { __interviewerDb?: Promise<Db> }).__interviewerDb = Promise.resolve(db);
  await db.insert(jobs).values({ id: "job1", ...jobIn, language: "en-US", status: "published", guide: templateGuide(jobIn), createdAt: t0, updatedAt: t0 });
});

beforeEach(() => {
  provider.text = "  I led the payments migration.  ";
  provider.durationInSeconds = 12.34;
  provider.calls = 0;
  process.env.SESSION_SECRET = SECRET;
});

describe("/api/stt", () => {
  it("returns the trimmed text and a receipt bound to it", async () => {
    const c = await candidateAsked();
    const res = await stt("?replyTo=1");
    expect(res.status).toBe(200);
    const data = (await res.json()) as { text: string; receipt: string };
    expect(data.text).toBe("I led the payments migration.");
    expect(verifyReceipt(data.receipt, { candidateId: c.id, seq: 1, text: data.text })).toEqual({ ok: true, durationMs: 12_340 });
  });

  it("binds the receipt to the question being answered even when the client does not say which", async () => {
    const c = await candidateAsked();
    const data = (await (await stt()).json()) as { text: string; receipt: string };
    expect(verifyReceipt(data.receipt, { candidateId: c.id, seq: 1, text: data.text }).ok).toBe(true);
  });

  it("refuses a recording for a question that has already been answered, before spending the provider call", async () => {
    await candidateAsked();
    const res = await stt("?replyTo=7");
    expect(res.status).toBe(409);
    expect(provider.calls).toBe(0);
  });

  it("gives no receipt when the provider heard nothing, and a null duration when it is unknown", async () => {
    await candidateAsked();
    provider.text = "   ";
    expect(await heard()).toEqual({ text: "", receipt: null });
    provider.text = "Hello there";
    provider.durationInSeconds = undefined;
    const c = await candidateAsked();
    const data = await heard();
    expect(verifyReceipt(data.receipt!, { candidateId: c.id, seq: 1, text: "Hello there" })).toEqual({ ok: true, durationMs: null });
  });

  it("gives no receipt (so the answer will be stored as device) when no usable SESSION_SECRET is set", async () => {
    await candidateAsked();
    process.env.SESSION_SECRET = "short";
    const data = await heard();
    expect(data.text).toBe("I led the payments migration.");
    expect(data.receipt).toBeNull();
  });

  it("answers 413 above 4 MB (Vercel's own limit is 4.5 MB) and does not call the provider", async () => {
    await candidateAsked();
    const res = await stt("?replyTo=1", 4 * 1024 * 1024 + 1);
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toMatch(/too long/i);
    expect(provider.calls).toBe(0);
  });

  it("still accepts a recording of exactly 4 MB", async () => {
    await candidateAsked();
    expect((await stt("?replyTo=1", 4 * 1024 * 1024)).status).toBe(200);
  });
});

describe("/api/interview/turn provenance", () => {
  it("stores voice, with the duration from the receipt, when the receipt verifies", async () => {
    const c = await candidateAsked();
    const { text, receipt } = await heard();
    const res = await turn({ text, source: "voice", receipt, replyTo: 1, durationMs: 99 }); // the client's 99 ms is ignored
    expect(res.status).toBe(200);
    const [row] = await candidateTurns(c.id);
    expect(row).toMatchObject({ source: "voice", durationMs: 12_340, text: "I led the payments migration." });
  });

  it("stores voice when the client sends no replyTo, because the receipt itself names the question", async () => {
    const c = await candidateAsked();
    const { text, receipt } = await heard("");
    expect((await turn({ text, source: "voice", receipt })).status).toBe(200);
    expect((await candidateTurns(c.id))[0]?.source).toBe("voice");
  });

  it("stores device, keeping the client's duration, when voice arrives without a receipt", async () => {
    const c = await candidateAsked();
    const res = await turn({ text: "I led the payments migration.", source: "voice", replyTo: 1, durationMs: 4200 });
    expect(res.status).toBe(200);
    expect((await candidateTurns(c.id))[0]).toMatchObject({ source: "device", durationMs: 4200 });
  });

  it("refuses a typed answer, and stores nothing, even for an invite that allowed typing before typed answers were retired", async () => {
    const c = await candidateAsked();
    await db.update(candidates).set({ allowText: true }).where(eq(candidates.id, c.id));
    const res = await turn({ text: "Typed answer", source: "text", replyTo: 1 });
    expect(res.status).toBe(400);
    expect(await candidateTurns(c.id)).toHaveLength(0);
    // The same candidate can still answer by voice.
    const { text, receipt } = await heard();
    expect((await turn({ text, source: "voice", receipt, replyTo: 1 })).status).toBe(200);
    expect((await candidateTurns(c.id))[0]?.source).toBe("voice");
  });

  it("rejects, and stores nothing, when the text was changed after transcription", async () => {
    const c = await candidateAsked();
    const { receipt } = await heard();
    const res = await turn({ text: "I led the payments migration. Also I run the company.", source: "voice", receipt, replyTo: 1 });
    expect(res.status).toBe(409);
    expect(await candidateTurns(c.id)).toHaveLength(0);
  });

  it("rejects a receipt issued to another candidate", async () => {
    await candidateAsked();
    const { text, receipt } = await heard();
    const mine = await candidateAsked();
    const res = await turn({ text, source: "voice", receipt, replyTo: 1 });
    expect(res.status).toBe(409);
    expect(await candidateTurns(mine.id)).toHaveLength(0);
  });

  it("rejects an expired receipt", async () => {
    const c = await candidateAsked();
    const receipt = issueReceipt({ candidateId: c.id, seq: 1, text: "I led the payments migration.", durationMs: 1000, now: Date.now() - RECEIPT_TTL_MS - 1000 });
    const res = await turn({ text: "I led the payments migration.", source: "voice", receipt, replyTo: 1 });
    expect(res.status).toBe(409);
    expect(await candidateTurns(c.id)).toHaveLength(0);
  });

  it("rejects a receipt that was already used, with or without a replyTo", async () => {
    const c = await candidateAsked();
    const { text, receipt } = await heard();
    expect((await turn({ text, source: "voice", receipt, replyTo: 1 })).status).toBe(200);
    expect((await turn({ text, source: "voice", receipt })).status).toBe(409);
    const next = (await allTurns(c.id)).at(-1)!;
    expect((await turn({ text, source: "voice", receipt, replyTo: next.seq })).status).toBe(409);
    expect(await candidateTurns(c.id)).toHaveLength(1);
  });

  it("rejects a receipt issued for a different question", async () => {
    const c = await candidateAsked();
    const receipt = issueReceipt({ candidateId: c.id, seq: 3, text: "I led the payments migration.", durationMs: 1000 });
    const res = await turn({ text: "I led the payments migration.", source: "voice", receipt, replyTo: 1 });
    expect(res.status).toBe(409);
    expect(await candidateTurns(c.id)).toHaveLength(0);
  });

  it.each([
    ["garbage", "not-a-receipt"],
    ["empty body", "e30."],
    ["unsigned payload", `${Buffer.from("{}").toString("base64url")}.${"A".repeat(43)}`],
  ])("rejects a malformed receipt (%s)", async (_name, receipt) => {
    const c = await candidateAsked();
    const res = await turn({ text: "I led the payments migration.", source: "voice", receipt, replyTo: 1 });
    expect(res.status).toBe(409);
    expect(await candidateTurns(c.id)).toHaveLength(0);
  });

  it("does not use up the candidate's turn on a rejected receipt: the same answer can be sent again without one", async () => {
    const c = await candidateAsked();
    expect((await turn({ text: "Hello", source: "voice", receipt: "not-a-receipt", replyTo: 1 })).status).toBe(409);
    expect((await turn({ text: "Hello", source: "voice", replyTo: 1 })).status).toBe(200);
    expect((await candidateTurns(c.id))[0]?.source).toBe("device");
  });
});

describe("receipt module", () => {
  it("signs with a key derived from SESSION_SECRET, not with the secret itself", async () => {
    const receipt = issueReceipt({ candidateId: "c1", seq: 1, text: "hi", durationMs: null })!;
    const { createHmac } = await import("node:crypto");
    const [body, mac] = receipt.split(".");
    expect(mac).not.toBe(createHmac("sha256", SECRET).update(body!).digest("base64url"));
  });

  it("does not verify under a different SESSION_SECRET", () => {
    const receipt = issueReceipt({ candidateId: "c1", seq: 1, text: "hi", durationMs: null })!;
    process.env.SESSION_SECRET = "a-completely-different-secret-0123456789";
    expect(verifyReceipt(receipt, { candidateId: "c1", seq: 1, text: "hi" })).toEqual({ ok: false, reason: "signature" });
  });

  it("names the failed check for the server log", () => {
    const now = Date.now();
    const receipt = issueReceipt({ candidateId: "c1", seq: 1, text: "hi", durationMs: 500, now })!;
    const base = { candidateId: "c1", seq: 1, text: "hi", now };
    expect(verifyReceipt(receipt, base)).toEqual({ ok: true, durationMs: 500 });
    expect(verifyReceipt(receipt, { ...base, candidateId: "c2" })).toEqual({ ok: false, reason: "candidate" });
    expect(verifyReceipt(receipt, { ...base, seq: 2 })).toEqual({ ok: false, reason: "seq" });
    expect(verifyReceipt(receipt, { ...base, text: "hi!" })).toEqual({ ok: false, reason: "text" });
    expect(verifyReceipt(receipt, { ...base, now: now + RECEIPT_TTL_MS + 1 })).toEqual({ ok: false, reason: "expired" });
    expect(verifyReceipt("x", base)).toEqual({ ok: false, reason: "malformed" });
  });
});

describe("candidate data export", () => {
  it("says in plain words how each answer was captured", async () => {
    const c = await candidateAsked();
    const { text, receipt } = await heard();
    await turn({ text, source: "voice", receipt, replyTo: 1 });
    await turn({ text: "Second answer by browser speech", source: "voice", replyTo: (await allTurns(c.id)).at(-1)!.seq });
    // A typed answer can no longer be sent; one stored before typed answers were retired is still labelled.
    await db.insert(turns).values({ candidateId: c.id, seq: (await allTurns(c.id)).at(-1)!.seq + 1, role: "candidate", roundId: guideRound(), text: "Third answer typed", tMs: 0, source: "text" });

    const { GET } = await import("@/app/api/candidates/[id]/export/route");
    const res = await GET(new Request("http://localhost/x"), { params: Promise.resolve({ id: c.id }) });
    const packet = (await res.json()) as { transcript: { speaker: string; answeredBy: string | null; howCaptured: string | null }[] };
    const answers = packet.transcript.filter((t) => t.speaker === "candidate");
    expect(answers.map((a) => a.answeredBy)).toEqual(["voice", "device", "text"]);
    expect(answers.map((a) => a.howCaptured)).toEqual(["server transcript", "transcribed on the candidate's device, not checked by the server", "typed by the candidate"]);
    expect(packet.transcript.filter((t) => t.speaker === "interviewer").every((t) => t.howCaptured === null)).toBe(true);
  });
});
