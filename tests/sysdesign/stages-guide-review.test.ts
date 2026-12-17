import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/llm", async () => (await import("./prompt-capture")).capturingLlm());

import type { Db } from "@/lib/db";
import { candidates, jobs, reports, type Job } from "@/lib/db/schema";
import { finalize } from "@/lib/interview/session";
import { createInvite } from "@/lib/invite";
import { ensureReport } from "@/lib/report/generate";
import { comparison } from "@/lib/comparison";
import { completeSecondRatingIfFinished, saveRating } from "@/lib/review/ledger";
import { requiredCompetencyIds } from "@/lib/review/visibility";
import { getReviewView } from "@/lib/review/view";
import { loadSessionJob } from "@/lib/stages/guide";
import { candidateRow } from "../helpers/app-db";
import { MIN, compIds, guide, openGuideDb, sessionMaker, stageComps, three, two } from "./stages-guide-fixture";

let db: Db;
let jobRow: Job;
let session: ReturnType<typeof sessionMaker>;
beforeAll(async () => {
  ({ db, jobRow } = await openGuideDb());
  session = sessionMaker(db);
});
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "test-not-a-real-key";
});

const stored = async (id: string) => (await db.select().from(reports).where(eq(reports.candidateId, id)))[0]!.report;
async function stageSession(idx: number) {
  const c = await session(two, idx, { started: false });
  await db.update(candidates).set({ status: "completed", completedAt: new Date(), startedAt: new Date(Date.now() - 20 * MIN), secondRating: "requested", secondRatingDraw: 0.01 }).where(eq(candidates.id, c.id));
  return candidateRow(db, c.id);
}

describe("report, review and comparison read the stage's competencies", () => {
  it("the report covers exactly the stage's competencies (no answers: every competency of the guide it was given)", async () => {
    const c = await stageSession(0);
    expect(await ensureReport(db, c.id, { actor: "system" })).toBe("ready");
    const report = await stored(c.id);
    const comps = stageComps(two[0]!);
    expect(report.competencies.map((x) => x.competencyId).sort()).toEqual(comps.sort());
    expect(comps.length).toBeLessThan(compIds(guide).length);
    const other = await stageSession(1);
    expect(await ensureReport(db, other.id, { actor: "system" })).toBe("ready");
    expect((await stored(other.id)).competencies.map((x) => x.competencyId).sort()).toEqual(stageComps(two[1]!).sort());
  });

  it("a finished stage has no report until one is asked for; then it covers that stage, and its reviewer sees it once they have scored it", async () => {
    for (const idx of [0, 1, 2]) {
      const c = await session(three, idx);
      await finalize(db, c, "completed");
      expect((await candidateRow(db, c.id)).reportStatus).toBe("none");
      expect(await db.select().from(reports).where(eq(reports.candidateId, c.id))).toHaveLength(0);
      expect(await ensureReport(db, c.id, { actor: "system" })).toBe("ready");
      const comps = stageComps(three[idx]!);
      const [row] = await db.select().from(reports).where(eq(reports.candidateId, c.id));
      expect(row!.report.competencies.map((x) => x.competencyId).sort(), `stage ${idx + 1}`).toEqual([...comps].sort());
      const rater = { email: `stage-rater-${idx}@example.com` };
      const before = (await getReviewView(db, c.id, rater))!;
      expect(before.hasReport).toBe(true);
      expect(before.aiVisible).toBe(false);
      for (const competencyId of comps) await saveRating(db, { candidate: await candidateRow(db, c.id), competencyId, score: 3, rater, role: "first" });
      const after = (await getReviewView(db, c.id, rater))!;
      expect(after.aiVisible, `stage ${idx + 1}`).toBe(true);
      expect(after.overall).toBeDefined();
      expect(after.competencies.map((x) => x.id)).toEqual(comps);
    }
  });

  it("requiredCompetencyIds, the review view and the 'unrated' list are the stage's", async () => {
    const c = await stageSession(0);
    const comps = stageComps(two[0]!);
    const view = await getReviewView(db, c.id, { email: "rater@example.com" });
    expect(view!.competencies.map((x) => x.id)).toEqual(comps);
    expect(view!.unrated.sort()).toEqual([...comps].sort());
    expect(requiredCompetencyIds(await loadSessionJob(db, jobRow, c), null)).toEqual(comps);
  });

  it("a blind second rating completes when the stage's competencies are rated", async () => {
    const c = await stageSession(0);
    const rater = { email: "second@example.com" };
    for (const id of stageComps(two[0]!)) {
      expect(await completeSecondRatingIfFinished(db, jobRow, null, c.id, rater)).toBe(false);
      await saveRating(db, { candidate: await candidateRow(db, c.id), competencyId: id, score: 3, rater, role: "second" });
    }
    expect(await completeSecondRatingIfFinished(db, jobRow, null, c.id, rater)).toBe(true);
    expect((await candidateRow(db, c.id)).secondRating).toBe("done");
  });

  it("a combined session's second rating still needs every competency of the guide", async () => {
    const c = await session(null, 0, { started: false });
    await db.update(candidates).set({ status: "completed", secondRating: "requested", secondRatingDraw: 0.01 }).where(eq(candidates.id, c.id));
    const rater = { email: "second@example.com" };
    const all = compIds(guide);
    for (const id of all.slice(0, -1)) await saveRating(db, { candidate: await candidateRow(db, c.id), competencyId: id, score: 3, rater, role: "second" });
    expect(await completeSecondRatingIfFinished(db, jobRow, null, c.id, rater)).toBe(false);
    await saveRating(db, { candidate: await candidateRow(db, c.id), competencyId: all[all.length - 1]!, score: 3, rater, role: "second" });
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
    expect(s0.columns.map((c) => c.id)).toEqual(stageComps(two[0]!));
    expect(s0.rows.map((r) => r.candidate.id)).toEqual([a]);
    const s1 = await comparison(db, row!, { email: "r@example.com" }, { stageIndex: 1 });
    expect(s1.columns.map((c) => c.id)).toEqual(stageComps(two[1]!));
    expect(s1.rows.map((r) => r.candidate.id)).toEqual([b]);
    const plain = await comparison(db, jobRow, { email: "r@example.com" });
    expect(plain.columns.map((c) => c.id)).toEqual(compIds(guide));
  });
});
