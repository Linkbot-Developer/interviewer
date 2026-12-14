// fix1-engine: round-7 appsec A2 (an erasure during a turn leaves rows nothing would purge) and the uiux copy rows
// for the template guide and the scripted interviewer.
//   pnpm exec vitest run tests/sysdesign/fix1-engine
import { count, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The model layer is replaced; a test can hold the stream open to delete the candidate while a turn is in flight.
const llm = vi.hoisted(() => ({ text: "", gate: null as Promise<void> | null, started: null as (() => void) | null }));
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
      llm.started?.();
      if (llm.gate) await llm.gate;
      yield llm.text;
    },
  };
});

import { openDb, type Db } from "@/lib/db";
import { aiViews, auditLog, candidates, integrityEvents, jobs, ratings, reports, turns } from "@/lib/db/schema";
import { candidatePseudonym } from "@/lib/audit";
import { sweepErasedOrphans } from "@/lib/erasure-sweep";
import { templateGuide } from "@/lib/guide/mock";
import { guideIssues } from "@/lib/guide/schema";
import { runTurn } from "@/lib/interview/engine";
import { mockReply } from "@/lib/interview/mock";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite } from "@/lib/invite";
import { deleteCandidateData } from "@/lib/retention";

const MIN = 60_000;
const job = { title: "Senior Frontend Engineer", description: "We build a design system in React and TypeScript.", seniority: "Senior", lengthMinutes: 45 };
let db: Db;

beforeAll(async () => {
  process.env.SESSION_SECRET = "fix1-engine-test-secret-0123456789abcdef";
  db = await openDb(":memory:");
  const now = new Date();
  await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: templateGuide(job), createdAt: now, updatedAt: now });
});
beforeEach(() => {
  llm.text = "";
  llm.gate = null;
  llm.started = null;
  process.env.ANTHROPIC_API_KEY = "test-not-a-real-key"; // the model layer is mocked; this only makes the engine call it
});

async function newCandidate(state = initialState()) {
  const { token } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: `sam${Math.random()}@example.com`, ttlDays: 7, allowText: true });
  const started = await consumeInvite(db, token, { mode: "text", state, now: new Date(Date.now() - MIN) });
  if (!started.ok) throw new Error("could not start");
  return started.candidate;
}
const tableCounts = async (id: string) => {
  const n = async (table: typeof turns | typeof integrityEvents | typeof reports | typeof ratings | typeof aiViews) => (await db.select({ n: count() }).from(table).where(eq(table.candidateId, id)))[0]!.n;
  return { turns: await n(turns), integrityEvents: await n(integrityEvents), reports: await n(reports), ratings: await n(ratings), aiViews: await n(aiViews) };
};
const ZERO = { turns: 0, integrityEvents: 0, reports: 0, ratings: 0, aiViews: 0 };
const drain = async (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let all = "";
  for (let r = await reader.read(); !r.done; r = await reader.read()) all += decoder.decode(r.value);
  return all;
};
const job1 = async () => (await db.select().from(jobs).where(eq(jobs.id, "job1")))[0]!;

/** The rows an in-flight writer could leave for a candidate, one in each table. */
async function plantRows(id: string) {
  const now = new Date();
  await db.insert(turns).values({ candidateId: id, seq: 1, role: "interviewer", roundId: "r", text: "Echo of what the candidate said", tMs: 0 });
  await db.insert(integrityEvents).values({ candidateId: id, type: "paste", tMs: 1, detail: null, createdAt: now });
  await db.insert(reports).values({ candidateId: id, report: {} as never, source: "heuristic", createdAt: now });
  await db.insert(ratings).values({ id: `rt-${id}`, candidateId: id, jobId: "job1", competencyId: "c", score: 3, raterEmail: "a@example.com", role: "first", createdAt: now });
  await db.insert(aiViews).values({ id: `av-${id}`, candidateId: id, viewerKey: "email:a@example.com", firstAt: now });
  await db.insert(auditLog).values([
    { actor: "system", action: "report_failed", candidateId: id, jobId: "job1", detail: "some detail", createdAt: now },
    { actor: "qa@example.com", action: "typed_answers_allowed", candidateId: id, jobId: "job1", detail: "extra time", createdAt: now },
  ]);
}

describe("sweepErasedOrphans", () => {
  it("removes what is left for an erased candidate in all five tables, and folds its audit rows under the pseudonym", async () => {
    const gone = await newCandidate();
    const kept = await newCandidate();
    await plantRows(gone.id);
    await plantRows(kept.id);
    await db.update(candidates).set({ deletedAt: new Date(), state: initialState(), name: "", email: "" }).where(eq(candidates.id, gone.id));

    expect(await sweepErasedOrphans(db)).toBeGreaterThan(0);

    expect(await tableCounts(gone.id)).toEqual(ZERO);
    expect(await tableCounts(kept.id)).toEqual({ turns: 1, integrityEvents: 1, reports: 1, ratings: 1, aiViews: 1 });
    const [tomb] = await db.select().from(candidates).where(eq(candidates.id, gone.id));
    expect(tomb!.state).toBeNull();
    expect(await db.select().from(auditLog).where(eq(auditLog.candidateId, gone.id))).toHaveLength(0);
    const folded = await db.select().from(auditLog).where(eq(auditLog.candidateId, candidatePseudonym(gone.id)));
    expect(folded.map((a) => a.action).sort()).toEqual(["candidate_request", "report_failed"]);
    expect(folded.every((a) => a.detail === null)).toBe(true);
    expect(await db.select().from(auditLog).where(eq(auditLog.candidateId, kept.id))).toHaveLength(2); // a live candidate's audit rows are untouched
  });

  it("is idempotent", async () => {
    const gone = await newCandidate();
    await plantRows(gone.id);
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, gone.id));
    await sweepErasedOrphans(db);
    expect(await sweepErasedOrphans(db)).toBe(0);
  });

  it("runs at the end of deleteCandidateData, so one erasure also cleans up an earlier one that was raced", async () => {
    const earlier = await newCandidate();
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, earlier.id));
    await plantRows(earlier.id); // a writer that finished after that erasure
    const next = await newCandidate();
    expect(await deleteCandidateData(db, next.id, "qa@example.com", "recruiter request", false)).toBe(true);
    expect(await tableCounts(earlier.id)).toEqual(ZERO);
  });
});

describe("an erasure that lands while a turn is being generated", () => {
  it("leaves no turn, state, report or rating behind for that candidate", async () => {
    const g = templateGuide(job);
    const c = await newCandidate({ ...initialState(), roundIndex: 1, askedInRound: 1, seedIndex: 1 });
    await db.insert(turns).values({ candidateId: c.id, seq: 1, role: "interviewer", roundId: g.rounds[1]!.id, text: g.rounds[1]!.questions[0]!, tMs: 0 });
    llm.text = "[[stay]] What was your own part in that?"; // a thin answer gets a probe, and a probe is written by the model

    let release!: () => void;
    llm.gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (llm.started = resolve));
    const stream = await runTurn(db, c, await job1(), { kind: "answer", text: "We talked about it.", source: "text", replyTo: 1 });
    const reading = drain(stream);
    await started; // the model call is open: the turn holds the lock and has not saved its reply

    await deleteCandidateData(db, c.id, "qa@example.com", "recruiter request", false);
    release();
    const events = await reading;

    // The candidate's browser is told, not given an "end" for a reply that was never stored.
    expect(events).toContain('"t":"error"');
    expect(events).not.toContain('"t":"end"');
    // The reply and the state were not written (the conditional writes), and the sweep finds nothing to do.
    expect(await tableCounts(c.id)).toEqual(ZERO);
    const [tomb] = await db.select().from(candidates).where(eq(candidates.id, c.id));
    expect(tomb!.state).toBeNull();
    expect(tomb!.purgeAfter).toBeNull();
    expect(await sweepErasedOrphans(db)).toBe(0);
  });
});

describe("copy rows from uiux (guide/mock.ts and interview/mock.ts)", () => {
  const rounds = (seniority: string) => templateGuide({ ...job, seniority }).rounds;
  const of = (seniority: string, type: string) => rounds(seniority).find((r) => r.type === type)!.questions;

  it("uses the new template question wording", () => {
    const behavioral = of("Senior", "behavioral");
    expect(behavioral[0]).toBe("Tell me about a time you disagreed with a teammate. What was the situation, and what did you do?");
    expect(behavioral[1]).toBe("Tell me about a project that went wrong. What did you do, and what did you change afterwards?");
    expect(behavioral[3]).toBe("Give me an example of feedback that was difficult to accept. What did you do with it?");
    const technical = of("Senior", "technical");
    expect(technical[0]).toMatch(/^Tell me about a recent piece of work where you used .+\. What did you build, and what choices did you make between different options\?$/);
    expect(technical[1]).toMatch(/^How do you decide that something you built with .+ is ready to release\?$/);
    expect(technical[2]).toBe("Describe the hardest problem you fixed recently. How did you find the cause?");
    expect(of("Junior", "technical")[3]).toBe("Which skill are you trying to improve at the moment, and how?");
    expect(of("Senior", "situational")[0]).toBe("Imagine you join as Senior Frontend Engineer. A project is two weeks late and the client is unhappy. What do you do in your first week?");
    expect(of("Senior", "candidate_questions")[2]).toBe("Do you have any other questions before we finish?");
  });

  it("the new wording still passes the guide validation", () => {
    for (const seniority of ["Senior", "Junior"]) expect(guideIssues(templateGuide({ ...job, seniority }), job.lengthMinutes)).toEqual([]);
  });

  const common = { guide: templateGuide(job), candidateFirstName: "Sam", agencyName: "Acme Talent", jobDescription: job.description };
  it("the scripted probe and the lead-in to the next question use the new wording", () => {
    const state = { ...initialState(), roundIndex: 1, askedInRound: 1, seedIndex: 1 };
    const probe = mockReply({ ...common, state, directive: { kind: "free", canAdvance: false }, lastAnswer: "I usually just talk to them." });
    expect(probe.text).toBe("I'd like to understand that in more detail. Please give one specific example. What was the situation? What did you do yourself? What was the result?");
    const wrap = common.guide.rounds.length - 1;
    const next = mockReply({ ...common, state: { ...initialState(), roundIndex: wrap, askedInRound: 1, seedIndex: 1 }, directive: { kind: "free", canAdvance: false }, lastAnswer: "Yes there is one more thing I would like to add about the earlier project and how it ended up" });
    expect(next.text).toBe(`Thank you. ${common.guide.rounds[wrap]!.questions[1]}`);
  });
});
