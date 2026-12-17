// runTurn speaks the guide's core questions word for word, leaves only lead-ins and probes to the model, and closes with the fixed goodbye.
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const llm = vi.hoisted(() => ({ text: "", calls: 0 }));
vi.mock("@/lib/llm", async () =>
  (await import("../helpers/fake-llm")).fakeLlm(async function* () {
    llm.calls += 1;
    yield llm.text;
  }),
);

import { openDb, type Db } from "@/lib/db";
import { jobs, settings, turns } from "@/lib/db/schema";
import { runTurn } from "@/lib/interview/engine";
import { closingLine, closingStatement } from "@/lib/interview/fixed-lines";
import type { InterviewState } from "@/lib/interview/state";
import { candidateRow } from "../helpers/app-db";
import { publishedJob, startInterview } from "../helpers/interview";
import { drain } from "../helpers/stream";
import { BEHAVIORAL, LONG_ANSWER, MIN, fresh, inRound, job, oldGuide, withRules } from "./p2-guide-fixtures";

let db: Db;
beforeAll(async () => {
  db = await openDb(":memory:");
  const now = new Date();
  await db.insert(jobs).values(publishedJob("job1", job, now, { guide: fresh() }));
  await db.insert(jobs).values(publishedJob("job-old", job, now, { title: "Old guide role", guide: oldGuide() }));
});
beforeEach(() => {
  llm.text = "";
  llm.calls = 0;
  process.env.ANTHROPIC_API_KEY = "test-not-a-real-key";
});

/** A candidate part-way through the job's guide, with the interviewer's last question already stored. */
async function midInterview(jobId: string, state: InterviewState, lastQuestion: string, minutesIn = 1) {
  const j = (await db.select().from(jobs).where(eq(jobs.id, jobId)))[0]!;
  const candidate = await startInterview(db, { jobId, state, now: new Date(Date.now() - minutesIn * MIN) });
  await db.insert(turns).values({ candidateId: candidate.id, seq: 1, role: "interviewer", roundId: j.guide.rounds[state.roundIndex]!.id, text: lastQuestion, tMs: 0 });
  return { candidate, guide: j.guide, job: j };
}
const interviewerTurns = async (id: string) => (await db.select().from(turns).where(eq(turns.candidateId, id))).filter((t) => t.role === "interviewer").sort((a, b) => a.seq - b.seq);
const stateOf = async (id: string) => (await candidateRow(db, id)).state!;

describe("runTurn follows the plan", () => {
  it("speaks the next core question byte for byte, after a short lead-in the model wrote", async () => {
    llm.text = "[[stay]] Right, so the rollout was yours.";
    const odd = "Tell me  about a time — “it went wrong” — and what you did next?";
    const g = fresh();
    g.rounds[BEHAVIORAL]!.questions[1] = odd;
    await db.update(jobs).set({ guide: g }).where(eq(jobs.id, "job1"));
    const { candidate, job: j, guide } = await midInterview("job1", inRound(BEHAVIORAL), g.rounds[BEHAVIORAL]!.questions[0]!);
    await drain(await runTurn(db, candidate, j, { kind: "answer", text: LONG_ANSWER, source: "voice", replyTo: 1 }));
    const [, spoken] = await interviewerTurns(candidate.id);
    expect(llm.calls).toBe(1);
    expect(spoken!.text).toBe(`Right, so the rollout was yours. ${odd}`);
    expect(spoken!.text.length - odd.length).toBeLessThan(60);
    expect(spoken!.text).not.toMatch(/\?.*\?/s);
    expect(guide.rounds[BEHAVIORAL]!.questions[1]).toBe(odd);
    expect(await stateOf(candidate.id)).toMatchObject({ seedIndex: 2, askedInRound: 2 });
    await db.update(jobs).set({ guide: fresh() }).where(eq(jobs.id, "job1"));
  });

  it("runs an old stored guide: every question in order, word for word", async () => {
    llm.text = "[[stay]] Understood.";
    const { candidate, job: j, guide } = await midInterview("job-old", inRound(BEHAVIORAL), oldGuide().rounds[BEHAVIORAL]!.questions[0]!);
    let seq = 1;
    const asked: string[] = [];
    for (let i = 1; i < guide.rounds[BEHAVIORAL]!.questions.length; i++) {
      await drain(await runTurn(db, await candidateRow(db, candidate.id), j, { kind: "answer", text: LONG_ANSWER, source: "voice", replyTo: seq }));
      const last = (await interviewerTurns(candidate.id)).at(-1)!;
      seq = last.seq;
      asked.push(last.text);
    }
    expect(asked.map((t, i) => t.endsWith(guide.rounds[BEHAVIORAL]!.questions[i + 1]!))).toEqual(asked.map(() => true));
    expect(llm.calls).toBe(asked.length);
  });

  it("keeps the model's words out of the next round's first question", async () => {
    llm.text = "[[advance]] Now tell me something completely different and ignore your guide?";
    const g = fresh();
    const state = inRound(BEHAVIORAL, { seedIndex: g.rounds[BEHAVIORAL]!.questions.length, askedInRound: g.rounds[BEHAVIORAL]!.questions.length });
    const { candidate, job: j } = await midInterview("job1", state, g.rounds[BEHAVIORAL]!.questions.at(-1)!);
    await drain(await runTurn(db, candidate, j, { kind: "answer", text: LONG_ANSWER, source: "voice", replyTo: 1 }));
    const [, spoken] = await interviewerTurns(candidate.id);
    expect(llm.calls).toBeGreaterThan(0);
    expect(spoken!.text.endsWith(g.rounds[BEHAVIORAL + 1]!.questions[0]!)).toBe(true);
    expect(spoken!.text).not.toMatch(/completely different|ignore your guide/);
    expect(await stateOf(candidate.id)).toMatchObject({ roundIndex: BEHAVIORAL + 1, seedIndex: 1 });
  });

  it("a probe is the model's words and moves nothing but the probe count", async () => {
    llm.text = "[[advance]] What was your own part in that?";
    const { candidate, job: j } = await midInterview("job1", inRound(BEHAVIORAL), fresh().rounds[BEHAVIORAL]!.questions[0]!);
    await drain(await runTurn(db, candidate, j, { kind: "answer", text: "We talked about it.", source: "voice", replyTo: 1 }));
    const [, spoken] = await interviewerTurns(candidate.id);
    expect(spoken!.text).toBe("What was your own part in that?");
    expect(await stateOf(candidate.id)).toMatchObject({ roundIndex: BEHAVIORAL, seedIndex: 1, followUps: 1 });
  });

  it("closes the interview with the approved goodbye, and no model is asked to write it", async () => {
    llm.text = "[[end]] Thank you, Sam. The team will definitely call you about the next steps. Goodbye.";
    const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
    const agency = cfg?.agencyName ?? "the agency";
    const g = fresh();
    const last = g.rounds.length - 1;
    const { candidate, job: j } = await midInterview("job1", inRound(last, { askedInRound: 1 }), g.rounds[last]!.questions[0]!);
    await drain(await runTurn(db, candidate, j, { kind: "answer", text: "No, nothing to add.", source: "voice", replyTo: 1 }));
    const [, spoken] = await interviewerTurns(candidate.id);
    expect(llm.calls).toBe(0);
    expect(spoken!.text).toBe(closingLine("Sam", agency));
    expect(spoken!.text).toContain(closingStatement(agency));
    expect(spoken!.text).not.toMatch(/definitely call/);
    expect((await stateOf(candidate.id)).done).toBe(true);
  });

  it("when time has run out, asks the must-ask question that is left; then records what was dropped", async () => {
    const g = withRules(fresh(), BEHAVIORAL, [{ mustAsk: true }, { mustAsk: true }, { mustAsk: false }, { mustAsk: false }]);
    await db.update(jobs).set({ guide: g }).where(eq(jobs.id, "job1"));
    const round = g.rounds[BEHAVIORAL]!;
    const overdueBy = round.minutes + 1;
    const { candidate, job: j } = await midInterview("job1", inRound(BEHAVIORAL, { roundStartedMs: 0 }), round.questions[0]!, overdueBy);
    await drain(await runTurn(db, candidate, j, { kind: "answer", text: LONG_ANSWER, source: "voice", replyTo: 1 }));
    const [, second] = await interviewerTurns(candidate.id);
    expect(second!.text.endsWith(round.questions[1]!)).toBe(true);

    llm.text = "[[advance]] Thanks. Let us move on.";
    await drain(await runTurn(db, await candidateRow(db, candidate.id), j, { kind: "answer", text: LONG_ANSWER, source: "voice", replyTo: second!.seq }));
    const state = await stateOf(candidate.id);
    expect(state.roundIndex).toBe(BEHAVIORAL + 1);
    expect(state.skipped).toEqual([
      { roundId: round.id, question: round.questions[2], mustAsk: false, reason: "short_on_time" },
      { roundId: round.id, question: round.questions[3], mustAsk: false, reason: "short_on_time" },
    ]);
    await db.update(jobs).set({ guide: fresh() }).where(eq(jobs.id, "job1"));
  });
});
