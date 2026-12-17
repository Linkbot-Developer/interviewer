// b2 step 3: the stage-scoped guide (design-v2 D5, a3 F3). Every consumer of job.guide / job.lengthMinutes sees the session's
// own stage; combined, single-stage and legacy sessions see exactly today's job.
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const captured = vi.hoisted(() => ({ calls: [] as { stable: string; volatile: string; messages: { role: string; content: string }[] }[] }));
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
    streamReply: async function* (opts: { stable: string; volatile: string; messages: { role: string; content: string }[] }) {
      captured.calls.push({ stable: opts.stable, volatile: opts.volatile, messages: opts.messages });
      yield "[[stay]] Thank you.";
    },
  };
});

import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, reports, turns, type Job } from "@/lib/db/schema";
import { allCompetencies, type Guide } from "@/lib/guide/schema";
import { templateGuide } from "@/lib/guide/mock";
import { runTurn } from "@/lib/interview/engine";
import { allowedMinutes, finalize, touch } from "@/lib/interview/session";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite } from "@/lib/invite";
import { ensureReport } from "@/lib/report/generate";
import { comparison } from "@/lib/comparison";
import { completeSecondRatingIfFinished, saveRating } from "@/lib/review/ledger";
import { requiredCompetencyIds } from "@/lib/review/visibility";
import { getReviewView } from "@/lib/review/view";
import { guideForStage, loadSessionJob, sessionGuide, sessionJob } from "@/lib/stages/guide";
import { stagePresets } from "@/lib/stages/presets";
import type { StageDef } from "@/lib/stages/types";

const MIN = 60_000;
const jobBase = { title: "Senior Frontend Engineer", description: "We build a design system in React and TypeScript.", seniority: "Senior", lengthMinutes: 45 };
const guide: Guide = templateGuide(jobBase);
const three = stagePresets(guide).find((p) => p.id === "three")!.stages;
const two = stagePresets(guide).find((p) => p.id === "two")!.stages;
const ids = (g: Guide) => g.rounds.map((r) => r.id);
const compIds = (g: Guide) => allCompetencies(g).map((c) => c.id);

let db: Db;
let jobRow: Job;
beforeAll(async () => {
  process.env.SESSION_SECRET = "stages-guide-test-secret-0123456789abcdef";
  process.env.ALLOW_DEMO_MODE = "true";
  db = await openDb(":memory:");
  const now = new Date();
  await db.insert(jobs).values({ id: "job1", ...jobBase, language: "en-US", status: "published", guide, createdAt: now, updatedAt: now });
  jobRow = (await db.select().from(jobs).where(eq(jobs.id, "job1")))[0]!;
});
beforeEach(() => {
  captured.calls.length = 0;
  process.env.ANTHROPIC_API_KEY = "test-not-a-real-key";
});

let n = 0;
/** A session of an application with the given plan. `stageIndex` picks which stage this row is. */
async function session(plan: StageDef[] | null, stageIndex = 0, opts: { mode?: "combined" | "gated" | "scheduled"; started?: boolean; state?: ReturnType<typeof initialState> } = {}) {
  n += 1;
  const appId = `app-${n}`;
  await db.insert(applications).values({ id: appId, jobId: "job1", mode: opts.mode ?? (plan && plan.length > 1 ? "gated" : "combined"), stages: plan, status: "active", createdAt: new Date() });
  const { candidate, token } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: `sam${n}@example.com`, ttlDays: 7 });
  await db.update(candidates).set({ applicationId: appId, stageIndex, stageId: plan?.[stageIndex]?.id ?? null }).where(eq(candidates.id, candidate.id));
  // A later stage can only start once the earlier ones were proceeded.
  for (let i = 0; i < stageIndex; i++) {
    await db.insert(candidates).values({ id: `pre-${n}-${i}`, jobId: "job1", name: "Sam Lee", email: `sam${n}@example.com`, tokenHash: `pre-hash-${n}-${i}`, tokenExpiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(), applicationId: appId, stageIndex: i, stageId: plan?.[i]?.id ?? null, status: "completed", decision: "proceed" });
  }
  if (opts.started === false) return (await db.select().from(candidates).where(eq(candidates.id, candidate.id)))[0]!;
  const started = await consumeInvite(db, token, { state: opts.state ?? initialState(), now: new Date(Date.now() - MIN) });
  if (!started.ok) throw new Error("could not start");
  return started.candidate;
}
const fresh = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;
const drain = async (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let all = "";
  for (let r = await reader.read(); !r.done; r = await reader.read()) all += dec.decode(r.value);
  return all;
};

describe("guideForStage (pure)", () => {
  it("keeps only the stage's rounds, in guide order, with the competencies those rounds carry", () => {
    for (const stage of three) {
      const g = guideForStage(guide, stage);
      expect(ids(g)).toEqual(guide.rounds.filter((r) => stage.roundIds.includes(r.id)).map((r) => r.id));
      expect(compIds(g)).toEqual(compIds({ rounds: guide.rounds.filter((r) => stage.roundIds.includes(r.id)) }));
    }
    // The stages together cover every competency exactly once.
    expect(three.flatMap((s) => compIds(guideForStage(guide, s))).sort()).toEqual(compIds(guide).sort());
  });

  it("does not change its input, and ignores round ids the guide does not have", () => {
    const before = JSON.stringify(guide);
    const g = guideForStage(guide, { ...three[0]!, roundIds: [...three[0]!.roundIds, "ghost"] });
    expect(JSON.stringify(guide)).toBe(before);
    expect(ids(g)).toEqual(three[0]!.roundIds);
  });

  it("falls back to the whole guide when no round matches, instead of an empty interview", () => {
    expect(guideForStage(guide, { ...three[0]!, roundIds: ["ghost"] })).toEqual(guide);
  });
});

describe("sessionGuide / sessionJob: combined, single-stage and legacy are today's job, deep-equal", () => {
  const rows = async () => ({
    legacy: await session(null, 0, { started: false }), // application with no plan
    combined: await session(null, 0, { mode: "combined", started: false }),
    single: await session([{ ...three[0]!, roundIds: ids(guide), lengthMin: 20 }], 0, { mode: "gated", started: false }),
  });

  it("returns an unmodified guide and the job's own length", async () => {
    const { legacy, combined, single } = await rows();
    for (const c of [legacy, combined, single]) {
      const [app] = await db.select().from(applications).where(eq(applications.id, c.applicationId!));
      expect(sessionGuide(jobRow, c, app)).toEqual(jobRow.guide);
      expect(sessionJob(jobRow, c, app)).toEqual(jobRow);
      expect((await loadSessionJob(db, jobRow, c)).lengthMinutes).toBe(45);
      expect(await loadSessionJob(db, jobRow, c)).toEqual(jobRow);
    }
    // A row from an older build with no application at all.
    expect(sessionGuide(jobRow, { stageId: null, stageIndex: 0 }, null)).toEqual(jobRow.guide);
  });
});

describe("a 2-stage job", () => {
  it("projects the stage's rounds, competencies and its own length; finds the stage by id, then by index", async () => {
    const stage0 = await session(two, 0, { started: false });
    const stage1 = await session(two, 1, { started: false });
    const j0 = await loadSessionJob(db, jobRow, stage0);
    const j1 = await loadSessionJob(db, jobRow, stage1);
    expect(ids(j0.guide)).toEqual(two[0]!.roundIds);
    expect(ids(j1.guide)).toEqual(two[1]!.roundIds);
    expect(j0.lengthMinutes).toBe(two[0]!.lengthMin);
    expect(j1.lengthMinutes).toBe(two[1]!.lengthMin);
    expect(j0.title).toBe(jobRow.title);
    // No stage id on the row: the index decides.
    const noId = { ...stage1, stageId: null };
    expect(ids((await loadSessionJob(db, jobRow, noId)).guide)).toEqual(two[1]!.roundIds);
    // Idempotent: projecting a projected job gives the same job.
    expect(await loadSessionJob(db, j0, stage0)).toEqual(j0);
  });

  it("allowedMinutes uses the stage length, with the candidate's extra time", async () => {
    const c = await session(two, 0, { started: false });
    const sj = await loadSessionJob(db, jobRow, c);
    expect(allowedMinutes(sj, { timeFactor: 100 })).toBe(two[0]!.lengthMin);
    expect(allowedMinutes(sj, { timeFactor: 150 })).toBe(two[0]!.lengthMin * 1.5);
    expect(allowedMinutes(jobRow, { timeFactor: 100 })).toBe(45);
  });

  it("touch closes a stage session at the stage's allowance, not the job's", async () => {
    const short: StageDef[] = [{ ...two[0]!, lengthMin: 10 }, two[1]!];
    const c = await session(short, 0);
    const startedAgo = new Date(Date.now() - 25 * MIN); // past 1.5 x 10 + 5 = 20 min, well under 1.5 x 45 + 5
    await db.update(candidates).set({ startedAt: startedAgo, lastSeenAt: new Date(Date.now() - 5_000) }).where(eq(candidates.id, c.id));
    const row = await fresh(c.id);
    const sj = await loadSessionJob(db, jobRow, row);
    const after = await touch(db, row, allowedMinutes(sj, row));
    expect(after.status).toBe("completed");
    expect(after.endedReason).toBe("time_limit");
    const control = await session(null);
    await db.update(candidates).set({ startedAt: startedAgo, lastSeenAt: new Date(Date.now() - 5_000) }).where(eq(candidates.id, control.id));
    const crow = await fresh(control.id);
    expect((await touch(db, crow, allowedMinutes(await loadSessionJob(db, jobRow, crow), crow))).status).toBe("started");
  });

  it("the turn loop of stage 1 never emits a round outside its roundIds, and the prompt describes only those rounds", async () => {
    const c = await session(two, 0);
    const own = new Set(two[0]!.roundIds);
    let row = c;
    await drain(await runTurn(db, row, jobRow, { kind: "continue" })); // kickoff
    for (let i = 0; i < 40; i++) {
      row = await fresh(c.id);
      if (row.state?.done) break;
      await drain(await runTurn(db, row, jobRow, { kind: "answer", text: "I led the migration, split the work in three parts, and we shipped it in six weeks with no incidents.", source: "voice" }));
    }
    row = await fresh(c.id);
    expect(row.state?.done).toBe(true);
    const all = await db.select().from(turns).where(eq(turns.candidateId, c.id));
    expect(all.length).toBeGreaterThan(4);
    expect(all.every((t) => own.has(t.roundId))).toBe(true);
    // Every prompt names only this stage's rounds.
    const outside = guide.rounds.filter((r) => !own.has(r.id));
    expect(captured.calls.length).toBeGreaterThan(0);
    for (const call of captured.calls) {
      for (const r of outside) expect(call.stable + call.volatile).not.toContain(r.title);
    }
    const stable = captured.calls[0]!.stable;
    expect(stable).toContain(`Stage 1 of 2: ${two[0]!.title}`);
  });

  it("the later stage runs its own rounds only, and says which stage it is", async () => {
    const c = await session(two, 1);
    const own = new Set(two[1]!.roundIds);
    await drain(await runTurn(db, c, jobRow, { kind: "continue" }));
    let row = await fresh(c.id);
    for (let i = 0; i < 60 && !row.state?.done; i++) {
      await drain(await runTurn(db, row, jobRow, { kind: "answer", text: "We compared two options, picked the simpler one, and measured the result a month later.", source: "voice" }));
      row = await fresh(c.id);
    }
    const all = await db.select().from(turns).where(eq(turns.candidateId, c.id));
    expect(all.every((t) => own.has(t.roundId))).toBe(true);
    expect(captured.calls[0]!.stable).toContain(`Stage 2 of 2: ${two[1]!.title}`);
    expect(captured.calls[0]!.volatile).toMatch(new RegExp(`conversation has ${two[1]!.roundIds.length} short parts`));
  });

  it("each stage has its own closing line (stage n of m); the last stage and a combined session close as today", async () => {
    const stateAtEnd = (g: Guide) => ({ ...initialState(), roundIndex: g.rounds.length - 1, askedInRound: 9, seedIndex: 9 });
    const closing = async (plan: StageDef[] | null, idx: number) => {
      const sg = plan && plan.length > 1 ? guideForStage(guide, plan[idx]!) : guide;
      const c = await session(plan, idx, { state: stateAtEnd(sg) });
      const last = sg.rounds[sg.rounds.length - 1]!;
      await db.insert(turns).values({ candidateId: c.id, seq: 1, role: "interviewer", roundId: last.id, text: "Last question?", tMs: 0 });
      await db.update(candidates).set({ startedAt: new Date(Date.now() - 60 * MIN) }).where(eq(candidates.id, c.id));
      await drain(await runTurn(db, await fresh(c.id), jobRow, { kind: "answer", text: "That is my final answer, thank you for asking.", source: "voice" }));
      const all = await db.select().from(turns).where(eq(turns.candidateId, c.id));
      return all.filter((t) => t.role === "interviewer").map((t) => t.text).join("\n");
    };
    const first = await closing(two, 0);
    expect(first).toContain(`end of stage 1 of 2`);
    expect(first).toContain("The AI does not make that decision.");
    const last = await closing(two, 1);
    expect(last).toContain("That brings us to the end of the interview.");
    const plain = await closing(null, 0);
    expect(plain).toContain("That brings us to the end of the interview.");
    expect(plain).not.toMatch(/stage \d of \d/i);
  });
});

describe("report, review and comparison read the stage's competencies", () => {
  const stored = async (id: string) => (await db.select().from(reports).where(eq(reports.candidateId, id)))[0]!.report;
  async function stageSession(idx: number) {
    const c = await session(two, idx, { started: false });
    await db.update(candidates).set({ status: "completed", completedAt: new Date(), startedAt: new Date(Date.now() - 20 * MIN), secondRating: "requested", secondRatingDraw: 0.01 }).where(eq(candidates.id, c.id));
    return fresh(c.id);
  }

  it("the report covers exactly the stage's competencies (no answers: every competency of the guide it was given)", async () => {
    const c = await stageSession(0);
    expect(await ensureReport(db, c.id, { actor: "system" })).toBe("ready");
    const report = await stored(c.id);
    const stageComps = compIds(guideForStage(guide, two[0]!));
    expect(report.competencies.map((x) => x.competencyId).sort()).toEqual(stageComps.sort());
    expect(stageComps.length).toBeLessThan(compIds(guide).length);
    const other = await stageSession(1);
    expect(await ensureReport(db, other.id, { actor: "system" })).toBe("ready");
    expect((await stored(other.id)).competencies.map((x) => x.competencyId).sort()).toEqual(compIds(guideForStage(guide, two[1]!)).sort());
  });

  it("a finished stage has no report until one is asked for; then it covers that stage, and its reviewer sees it once they have scored it", async () => {
    for (const idx of [0, 1, 2]) {
      const c = await session(three, idx);
      await finalize(db, c, "completed");
      expect((await fresh(c.id)).reportStatus).toBe("none");
      expect(await db.select().from(reports).where(eq(reports.candidateId, c.id))).toHaveLength(0);
      expect(await ensureReport(db, c.id, { actor: "system" })).toBe("ready");
      const stageComps = compIds(guideForStage(guide, three[idx]!));
      const [row] = await db.select().from(reports).where(eq(reports.candidateId, c.id));
      expect(row!.report.competencies.map((x) => x.competencyId).sort(), `stage ${idx + 1}`).toEqual([...stageComps].sort());
      const rater = { email: `stage-rater-${idx}@example.com` };
      const before = (await getReviewView(db, c.id, rater))!;
      expect(before.hasReport).toBe(true);
      expect(before.aiVisible).toBe(false);
      for (const competencyId of stageComps) await saveRating(db, { candidate: await fresh(c.id), competencyId, score: 3, rater, role: "first" });
      const after = (await getReviewView(db, c.id, rater))!;
      expect(after.aiVisible, `stage ${idx + 1}`).toBe(true);
      expect(after.overall).toBeDefined();
      expect(after.competencies.map((x) => x.id)).toEqual(stageComps);
    }
  });

  it("requiredCompetencyIds, the review view and the 'unrated' list are the stage's", async () => {
    const c = await stageSession(0);
    const stageComps = compIds(guideForStage(guide, two[0]!));
    const viewer = { email: "rater@example.com" };
    const view = await getReviewView(db, c.id, viewer);
    expect(view!.competencies.map((x) => x.id)).toEqual(stageComps);
    expect(view!.unrated.sort()).toEqual([...stageComps].sort());
    // The pure helper stays a function of the job it is handed.
    expect(requiredCompetencyIds(await loadSessionJob(db, jobRow, c), null)).toEqual(stageComps);
  });

  it("a blind second rating completes when the stage's competencies are rated", async () => {
    const c = await stageSession(0);
    const stageComps = compIds(guideForStage(guide, two[0]!));
    const rater = { email: "second@example.com" };
    for (const id of stageComps) {
      expect(await completeSecondRatingIfFinished(db, jobRow, null, c.id, rater)).toBe(false);
      await saveRating(db, { candidate: await fresh(c.id), competencyId: id, score: 3, rater, role: "second" });
    }
    expect(await completeSecondRatingIfFinished(db, jobRow, null, c.id, rater)).toBe(true);
    expect((await fresh(c.id)).secondRating).toBe("done");
  });

  it("a combined session's second rating still needs every competency of the guide", async () => {
    const c = await session(null, 0, { started: false });
    await db.update(candidates).set({ status: "completed", secondRating: "requested", secondRatingDraw: 0.01 }).where(eq(candidates.id, c.id));
    const rater = { email: "second@example.com" };
    const all = compIds(guide);
    for (const id of all.slice(0, -1)) await saveRating(db, { candidate: await fresh(c.id), competencyId: id, score: 3, rater, role: "second" });
    expect(await completeSecondRatingIfFinished(db, jobRow, null, c.id, rater)).toBe(false);
    await saveRating(db, { candidate: await fresh(c.id), competencyId: all[all.length - 1]!, score: 3, rater, role: "second" });
    expect(await completeSecondRatingIfFinished(db, jobRow, null, c.id, rater)).toBe(true);
  });

  it("the comparison of a multi-stage job takes one stage: its columns, and only that stage's sessions", async () => {
    const staged = { ...jobRow, id: "job-staged", stageMode: "gated" as const, stages: two };
    await db.insert(jobs).values({ ...staged, createdAt: new Date(), updatedAt: new Date() });
    const mk = async (idx: number, email: string) => {
      const { candidate } = await createInvite(db, { jobId: "job-staged", name: email, email, ttlDays: 7 });
      await db.update(candidates).set({ status: "completed", stageIndex: idx, stageId: two[idx]!.id }).where(eq(candidates.id, candidate.id));
      return candidate.id;
    };
    const a = await mk(0, "a@example.com");
    const b = await mk(1, "b@example.com");
    const [row] = await db.select().from(jobs).where(eq(jobs.id, "job-staged"));
    const s0 = await comparison(db, row!, { email: "r@example.com" }, { stageIndex: 0 });
    expect(s0.columns.map((c) => c.id)).toEqual(compIds(guideForStage(guide, two[0]!)));
    expect(s0.rows.map((r) => r.candidate.id)).toEqual([a]);
    const s1 = await comparison(db, row!, { email: "r@example.com" }, { stageIndex: 1 });
    expect(s1.columns.map((c) => c.id)).toEqual(compIds(guideForStage(guide, two[1]!)));
    expect(s1.rows.map((r) => r.candidate.id)).toEqual([b]);
    // A combined job's comparison is unchanged.
    const plain = await comparison(db, jobRow, { email: "r@example.com" });
    expect(plain.columns.map((c) => c.id)).toEqual(compIds(guide));
  });
});

