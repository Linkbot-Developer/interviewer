import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { setReviewerScore } from "@/app/dashboard/actions";
import { saveSecondRating } from "@/app/dashboard/review/actions";
import { SECOND_RATING_SHARE, secondRatingDraw } from "@/lib/review/second-rating";
import { getReviewView } from "@/lib/review/view";
import { candidateRow } from "../helpers/app-db";
import { fd } from "../helpers/form";
import { ENV_EMAIL, auditOf, compIds, completedCandidate, db, drawnCandidate, rateAll, ratingsOf, signInAs, undrawnCandidate, useReviewDb, userA, userB, viewerA, viewerB } from "./p2-review-fixture";

const secondRatingsOf = async (candidateId: string) => (await ratingsOf(candidateId)).filter((r) => r.role === "second");

useReviewDb("p2-review-ratings");

describe("the ratings ledger", () => {
  it("is append-only: saving again adds a row, the latest wins, and nothing is updated", async () => {
    const c = await undrawnCandidate();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "2" }));
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    const rows = await ratingsOf(c.id);
    expect(rows.map((r) => r.score).sort()).toEqual([2, 4]);
    const v = (await getReviewView(db, c.id, viewerA()))!;
    expect(v.myRatings.find((r) => r.competencyId === compIds[0])?.score).toBe(4);
    expect((await candidateRow(db, c.id)).reviewerScores).toEqual({ [compIds[0]!]: 4 });
    expect(rows[0]).toMatchObject({ role: "first", raterEmail: userA.email, raterUserId: userA.id, jobId: "job1" });
  });

  it("stores a cleared score as a null rating (no evidence) and keeps the form key and audit action", async () => {
    const c = await completedCandidate();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "" }));
    const [row] = await ratingsOf(c.id);
    expect(row!.score).toBeNull();
    expect(await auditOf(c.id, "reviewer_score_set")).toHaveLength(1);
  });

  it("audits a rating without the score value", async () => {
    const c = await completedCandidate();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "5" }));
    const [a] = await auditOf(c.id, "reviewer_score_set");
    expect(a!.detail).toBe(compIds[0]);
    expect(a!.detail).not.toMatch(/5/);
  });

  it("rejects scores outside 1-5 and unknown competencies, writing nothing", async () => {
    const c = await completedCandidate();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "9" }));
    await setReviewerScore(c.id, "nope", fd({ score: "3" }));
    expect(await ratingsOf(c.id)).toHaveLength(0);
  });
});

describe("blind second rating", () => {
  it("the draw is reproducible, uniform enough, and about the configured share over 1,000 ids", () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `candidate-${i}`);
    const first = ids.map(secondRatingDraw);
    expect(ids.map(secondRatingDraw)).toEqual(first);
    for (const u of first) expect(u >= 0 && u < 1).toBe(true);
    const picked = first.filter((u) => u < SECOND_RATING_SHARE).length;
    expect(picked).toBeGreaterThan(160);
    expect(picked).toBeLessThan(240);
    expect(SECOND_RATING_SHARE).toBe(0.2);
  });

  it("the first rating records the draw once and requests a second rating for a drawn interview", async () => {
    const c = await drawnCandidate();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "3" }));
    const row = await candidateRow(db, c.id);
    expect(row.secondRatingDraw).toBe(secondRatingDraw(c.id));
    expect(row.secondRating).toBe("requested");
    await setReviewerScore(c.id, compIds[1]!, fd({ score: "3" }));
    expect((await candidateRow(db, c.id)).secondRatingDraw).toBe(secondRatingDraw(c.id));
  });

  it("an interview not drawn is never requested", async () => {
    const c = await undrawnCandidate();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "3" }));
    expect((await candidateRow(db, c.id)).secondRating).toBeNull();
  });

  it("the second rater sees no first scores and no AI numbers, and the interview is marked done after their last score", async () => {
    const c = await drawnCandidate();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id, "2");
    await signInAs(userB.email, userB.id);
    let v = (await getReviewView(db, c.id, viewerB()))!;
    expect(v.canSecondRate).toBe(true);
    expect(v.aiVisible).toBe(false);
    expect(v.myRatings).toEqual([]);
    expect(JSON.stringify(v)).not.toContain("3.62");
    for (let i = 0; i < compIds.length - 1; i++) await saveSecondRating(c.id, compIds[i]!, fd({ score: "4" }));
    v = (await getReviewView(db, c.id, viewerB()))!;
    expect(v.aiVisible).toBe(false);
    expect(v.unrated).toEqual([compIds.at(-1)]);
    expect(v.myRatings.every((r) => r.score === 4 && r.role === "second")).toBe(true);
    expect(v.secondRating).toBe("requested");
    await saveSecondRating(c.id, compIds.at(-1)!, fd({ score: "5" }));
    v = (await getReviewView(db, c.id, viewerB()))!;
    expect(v.secondRating).toBe("done");
    expect(v.aiVisible).toBe(true);
    expect(v.overall?.band).toBe("solid");
    expect(v.myRatings.some((r) => r.score === 2)).toBe(false);
    expect(await secondRatingsOf(c.id)).toHaveLength(compIds.length);
    const trail = await auditOf(c.id, "second_rating_saved");
    expect(trail).toHaveLength(compIds.length);
    for (const a of trail) expect(a.detail).toMatch(/^[a-z0-9_-]+$/i);
  });

  it("the second rater must be a different person from the first", async () => {
    const c = await drawnCandidate();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id);
    await saveSecondRating(c.id, compIds[0]!, fd({ score: "3" }));
    expect(await secondRatingsOf(c.id)).toHaveLength(0);
    expect((await getReviewView(db, c.id, viewerA()))!.canSecondRate).toBe(false);
  });

  it("without a user id, the same email is the same person", async () => {
    const c = await drawnCandidate();
    await signInAs(ENV_EMAIL, null);
    await rateAll(c.id);
    await saveSecondRating(c.id, compIds[0]!, fd({ score: "3" }));
    expect(await secondRatingsOf(c.id)).toHaveLength(0);
  });

  it("a second rater cannot also act as a first rater on that interview", async () => {
    const c = await drawnCandidate();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id);
    await signInAs(userB.email, userB.id);
    await saveSecondRating(c.id, compIds[0]!, fd({ score: "3" }));
    await setReviewerScore(c.id, compIds[1]!, fd({ score: "3" }));
    const mine = (await ratingsOf(c.id)).filter((r) => r.raterEmail === userB.email);
    expect(mine.map((r) => r.role)).toEqual(["second"]);
  });

  it("a second rating needs a request: refused when none was drawn, or the interview is not completed", async () => {
    const c = await undrawnCandidate();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id);
    await signInAs(userB.email, userB.id);
    await saveSecondRating(c.id, compIds[0]!, fd({ score: "3" }));
    expect(await secondRatingsOf(c.id)).toHaveLength(0);
  });
});
