// b2 step 5: blindness across stages (design-v2 D8, a1 section 3, a3 F10).
// A rater of stage N+1 sees nothing from other stages before rating it (the recruiter included); a blind second rater of a
// stage also does not see later stages' existence, the application's outcome, link state or waitingOn; the blind rater of a
// stage cannot decide it. b3's getPipeline / getApplicationView reuse stageBlindness and canDecide.
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, ratings, reports, type Candidate } from "@/lib/db/schema";
import { allCompetencies } from "@/lib/guide/schema";
import { templateGuide } from "@/lib/guide/mock";
import { canDecide, saveRating, stageBlindness } from "@/lib/review/ledger";
import { getReviewView } from "@/lib/review/view";
import type { Viewer } from "@/lib/review/visibility";
import { guideForStage } from "@/lib/stages/guide";
import { stagePresets } from "@/lib/stages/presets";

const jobBase = { title: "Finance Lead", description: "Billing.", seniority: "Senior", lengthMinutes: 45 };
const guide = templateGuide(jobBase);
const plan = stagePresets(guide).find((p) => p.id === "three")!.stages;
const comps = (i: number) => allCompetencies(guideForStage(guide, plan[i]!)).map((c) => c.id);

const first: Viewer = { email: "first@example.com", userId: "u-first" };
const blind: Viewer = { email: "blind@example.com", userId: "u-blind" };
const other: Viewer = { email: "other@example.com", userId: "u-other" };
const admin: Viewer = { email: "boss@example.com", userId: null };

let db: Db;
beforeAll(async () => {
  process.env.SESSION_SECRET = "stages-blindness-test-secret-0123456789ab";
  db = await openDb(":memory:");
  const now = new Date();
  await db.insert(jobs).values({ id: "job1", ...jobBase, language: "en-US", status: "published", guide, createdAt: now, updatedAt: now });
});

let n = 0;
type S = { id: string; row: Candidate };
/** An application with `count` completed sessions. `drawn` lists the stage indexes drawn for a blind second rating. Stage 0 carries a recruiter decision. */
async function build(count = 2, drawn: number[] = [0]): Promise<{ appId: string; s: S[] }> {
  n += 1;
  const appId = `app-${n}`;
  await db.insert(applications).values({ id: appId, jobId: "job1", mode: "gated", stages: plan.slice(0, count), status: "active", createdAt: new Date() });
  const s: S[] = [];
  for (let i = 0; i < count; i++) {
    const id = `c-${n}-${i}`;
    await db.insert(candidates).values({
      id,
      jobId: "job1",
      name: "Pat",
      email: `pat${n}@example.com`,
      tokenHash: `h-${n}-${i}`,
      tokenExpiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
      applicationId: appId,
      stageIndex: i,
      stageId: plan[i]!.id,
      status: "completed",
      completedAt: new Date(),
      decision: i === 0 ? "proceed" : null,
      decisionBy: i === 0 ? first.email : null,
      secondRating: drawn.includes(i) ? "requested" : null,
      secondRatingDraw: drawn.includes(i) ? 0.01 : 0.9,
    });
    s.push({ id, row: (await db.select().from(candidates).where(eq(candidates.id, id)))[0]! });
  }
  return { appId, s };
}
const rate = async (c: S, who: Viewer, role: "first" | "second", only?: string[]) => {
  for (const cid of only ?? comps(c.row.stageIndex)) await saveRating(db, { candidate: (await db.select().from(candidates).where(eq(candidates.id, c.id)))[0]!, competencyId: cid, score: 3, rater: who, role });
};
const fresh = async (c: S) => (await db.select().from(candidates).where(eq(candidates.id, c.id)))[0]!;
const ids = (set: Set<string>) => [...set].sort();

describe("stageBlindness", () => {
  it("a first rater of stage 1 who has not rated stage 2 cannot open stage 1 (a1 rule 2: the decider too); after rating stage 2 nothing is hidden", async () => {
    const { appId, s } = await build();
    await rate(s[0]!, first, "first");
    const b = await stageBlindness(db, appId, first);
    expect(ids(b.hiddenSessionIds)).toEqual([s[0]!.id]);
    expect(b.blindSessionIds.size).toBe(0);
    expect(b.hideAfterStageIndex).toBeNull();
    expect(b.hideApplicationOutcome).toBe(false);
    await rate(s[1]!, first, "first");
    const after = await stageBlindness(db, appId, first);
    expect(after.hiddenSessionIds.size).toBe(0);
  });

  it("a blind second rater of stage 1 (and any recruiter who rated nothing, the administrator included) is blind on stage 1 and cannot see stage 2 or the outcome", async () => {
    const { appId, s } = await build();
    await rate(s[0]!, first, "first");
    for (const v of [blind, other, admin]) {
      const b = await stageBlindness(db, appId, v);
      expect(ids(b.blindSessionIds), v.email).toEqual([s[0]!.id]);
      expect(ids(b.hiddenSessionIds), v.email).toEqual([s[1]!.id]); // stage 2 is not theirs to see while they are blind on stage 1
      expect(b.hideAfterStageIndex, v.email).toBe(0);
      expect(b.hideApplicationOutcome, v.email).toBe(true);
    }
  });

  it("the blind second rater of stage 2 sees nothing of stage 1 (rule 1), and stages after stage 2 stay hidden", async () => {
    const { appId, s } = await build(3, [1]);
    await rate(s[1]!, first, "first");
    const b = await stageBlindness(db, appId, blind);
    expect(ids(b.blindSessionIds)).toEqual([s[1]!.id]);
    expect(b.hideAfterStageIndex).toBe(1);
    expect(b.hiddenSessionIds.has(s[0]!.id)).toBe(true);
    expect(b.hiddenSessionIds.has(s[2]!.id)).toBe(true);
    expect(b.hiddenSessionIds.has(s[1]!.id)).toBe(false);
  });

  it("with no draw and nothing rated, nothing is hidden and nobody is blind", async () => {
    const { appId } = await build(2, []);
    for (const v of [first, blind, other, admin]) {
      const b = await stageBlindness(db, appId, v);
      expect(b.hiddenSessionIds.size + b.blindSessionIds.size).toBe(0);
      expect(b.hideApplicationOutcome).toBe(false);
    }
  });

  it("a session that is not completed, cancelled, or erased asks nothing of the viewer", async () => {
    const { appId, s } = await build(2, []);
    await rate(s[0]!, first, "first");
    await db.update(candidates).set({ status: "started", completedAt: null }).where(eq(candidates.id, s[1]!.id));
    expect((await stageBlindness(db, appId, first)).hiddenSessionIds.size).toBe(0);
    await db.update(candidates).set({ status: "completed", cancelledAt: new Date() }).where(eq(candidates.id, s[1]!.id));
    expect((await stageBlindness(db, appId, first)).hiddenSessionIds.size).toBe(0);
  });

  it("once the second rating is done the viewer is no longer blind (but may still not decide that stage)", async () => {
    const { appId, s } = await build();
    await rate(s[0]!, first, "first");
    await rate(s[0]!, blind, "second");
    await db.update(candidates).set({ secondRating: "done" }).where(eq(candidates.id, s[0]!.id));
    expect((await stageBlindness(db, appId, blind)).blindSessionIds.size).toBe(0);
    expect((await canDecide(db, blind, await fresh(s[0]!))).ok).toBe(false);
  });
});

describe("canDecide", () => {
  it("the first rater may decide their stages; the blind second rater (and a recruiter who is blind on the stage) may not decide that stage or any later one", async () => {
    const { s } = await build();
    await rate(s[0]!, first, "first");
    expect((await canDecide(db, first, await fresh(s[0]!))).ok).toBe(true);
    expect((await canDecide(db, first, await fresh(s[1]!))).ok).toBe(true);
    for (const v of [blind, other, admin]) {
      expect((await canDecide(db, v, await fresh(s[0]!))).ok, v.email).toBe(false);
      expect((await canDecide(db, v, await fresh(s[1]!))).ok, `${v.email} on a later stage`).toBe(false);
    }
  });

  it("the refusal is generic: it names no decision, rating, stage outcome or draw", async () => {
    const { s } = await build();
    const r = await canDecide(db, blind, await fresh(s[0]!));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/second|blind|draw|proceed|advance|reject|hold|shortlist|rated/i);
  });

  it("a person who gave the second rating cannot decide that stage", async () => {
    const { s } = await build(2, [0]);
    await rate(s[0]!, first, "first");
    await rate(s[0]!, blind, "second");
    expect((await canDecide(db, blind, await fresh(s[0]!))).ok).toBe(false);
  });

  it("is unchanged for combined and legacy sessions: anyone may decide, as today", async () => {
    const { s } = await build(1, [0]);
    await db.update(applications).set({ mode: "combined", stages: null }).where(eq(applications.id, s[0]!.row.applicationId!));
    expect((await canDecide(db, blind, await fresh(s[0]!))).ok).toBe(true);
    await db.update(candidates).set({ applicationId: null }).where(eq(candidates.id, s[0]!.id));
    expect((await canDecide(db, blind, await fresh(s[0]!))).ok).toBe(true);
  });
});

describe("getReviewView per stage: viewer matrix", () => {
  it("each viewer sees only their own rows for the stage, the blind rater gets no quotes, and nothing of the other stage appears", async () => {
    const { s } = await build();
    // A scorecard with evidence quotes on each stage; in Rate first AI numbers show only to whoever has scored that stage in full.
    for (const [i, c] of s.entries()) {
      await db.insert(reports).values({
        candidateId: c.id,
        source: "claude",
        createdAt: new Date(),
        report: { summary: `STAGE-${i}-SUMMARY`, strengths: [], gaps: [], band: "strong", weightedScore: 4, coverage: 1, competencies: comps(i).map((id) => ({ competencyId: id, score: 4, rationale: `STAGE-${i}-RATIONALE`, evidence: [{ quote: `STAGE-${i}-QUOTE`, verified: true, turnSeq: 1 }] })) } as never,
      });
    }
    await rate(s[0]!, first, "first");
    const mark = (v: Awaited<ReturnType<typeof getReviewView>>) => JSON.stringify(v);

    const f0 = await getReviewView(db, s[0]!.id, first);
    expect(f0!.myRatings.map((r) => r.competencyId).sort()).toEqual(comps(0).sort());
    expect(f0!.quotesWithheld).toBe(false);
    expect(f0!.canSecondRate).toBe(false);
    expect(f0!.unrated).toEqual([]);
    // The first rater has scored stage 1 in full, so its AI assessment is open to them; nothing of stage 2 shows through.
    expect(f0!.aiVisible).toBe(true);
    expect(f0!.overall?.summary).toBe("STAGE-0-SUMMARY");
    expect(mark(f0)).not.toMatch(/STAGE-1/);

    for (const v of [blind, other, admin]) {
      const v0 = await getReviewView(db, s[0]!.id, v);
      expect(v0!.canSecondRate, v.email).toBe(true);
      expect(v0!.quotesWithheld, v.email).toBe(true);
      expect(v0!.myRatings, v.email).toEqual([]);
      expect([...v0!.unrated].sort(), v.email).toEqual([...comps(0)].sort());
      expect(v0!.competencies.every((c) => c.quotes.length === 0), v.email).toBe(true);
      expect(mark(v0), v.email).not.toMatch(/STAGE-|first@example|proceed/);
      // Stage 2 is its own view with its own competencies; the first rater's stage-1 ratings do not show through.
      const v1 = await getReviewView(db, s[1]!.id, v);
      expect(v1!.competencies.map((c) => c.id), v.email).toEqual(comps(1));
      expect(v1!.myRatings, v.email).toEqual([]);
      expect(v1!.secondRating, v.email).toBeNull();
      expect(mark(v1), v.email).not.toMatch(/first@example/);
    }
    const f1 = await getReviewView(db, s[1]!.id, first);
    expect(f1!.competencies.map((c) => c.id)).toEqual(comps(1));
    expect(f1!.myRatings).toEqual([]); // the stage-1 ratings are not stage 2's
    expect([...f1!.unrated].sort()).toEqual([...comps(1)].sort());
    expect(await db.select().from(ratings).where(eq(ratings.candidateId, s[1]!.id))).toHaveLength(0);
  });
});
