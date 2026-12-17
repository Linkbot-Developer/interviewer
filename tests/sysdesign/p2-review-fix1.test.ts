import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { setReviewerScore, trySetReviewerScore } from "@/app/dashboard/actions";
import { saveSecondRating, setReviewMode, trySaveSecondRating } from "@/app/dashboard/review/actions";
import { aiViews, candidates, jobs } from "@/lib/db/schema";
import { comparison } from "@/lib/comparison";
import { deleteCandidateData } from "@/lib/retention";
import { GET as candidateExport } from "@/app/api/candidates/[id]/export/route";
import { DRAWN_FOR_SECOND_RATING, recordAiView, saveRating } from "@/lib/review/ledger";
import { getReviewView } from "@/lib/review/view";
import { candidateRow } from "../helpers/app-db";
import { fd } from "../helpers/form";
import { ENV_EMAIL, NOW, compIds, completed, db, ratingsOf, shut, signInAs, useReviewDb, userA, userB, viewerA, viewerB, withDraw } from "./p2-review-fix1-fixture";

useReviewDb();

const score = (candidateId: string, competencyId: string, value: string) => setReviewerScore(candidateId, competencyId, fd({ score: value }));
const jobRow = async (id: string) => (await db.select().from(jobs).where(eq(jobs.id, id)))[0]!;
const exportPacket = async (id: string) => JSON.parse(await (await candidateExport(new Request("http://localhost/x"), { params: Promise.resolve({ id }) })).text());

describe("items 1 and 8: an administrator switches a job to Assisted and back", () => {
  it("setReviewMode(assisted) succeeds with no error, whatever the agreement live-at time, and the job's reviewers see the AI's assessment", async () => {
    await signInAs(ENV_EMAIL, null);
    shut();
    const c = await completed("jobR");
    expect((await getReviewView(db, c.id, viewerA()))!.aiVisible).toBe(false);
    expect(await setReviewMode("jobR", "assisted")).toEqual({ ok: true });
    expect((await jobRow("jobR")).reviewMode).toBe("assisted");
    const assisted = (await getReviewView(db, c.id, viewerA()))!;
    expect(assisted.aiVisible).toBe(true);
    expect(assisted.overall?.band).toBe("solid");
    expect(await setReviewMode("jobR", "rate_first")).toEqual({ ok: true });
    expect((await getReviewView(db, c.id, viewerA()))!.aiVisible).toBe(false);
  });
});

describe("item 2: the blind second rating and the shared mirror", () => {
  it("a drawn interview never gets the candidates.reviewerScores mirror", async () => {
    const c = await withDraw(true);
    await signInAs(userA.email, userA.id);
    await score(c.id, compIds[0]!, "4");
    const row = await candidateRow(db, c.id);
    expect(row.secondRating).toBe("requested");
    expect(row.reviewerScores).toBeNull();
    expect(await ratingsOf(c.id)).toHaveLength(1);
  });

  it("an interview that is not drawn still gets the mirror from its single first rater", async () => {
    const c = await withDraw(false);
    await signInAs(userA.email, userA.id);
    await score(c.id, compIds[0]!, "4");
    expect((await candidateRow(db, c.id)).reviewerScores).toEqual({ [compIds[0]!]: 4 });
  });

  it("never merges raters: a second first-rater does not write into, or read from, the mirror", async () => {
    const c = await withDraw(false);
    await signInAs(userA.email, userA.id);
    await score(c.id, compIds[0]!, "4");
    await signInAs(userB.email, userB.id);
    await score(c.id, compIds[1]!, "2");
    expect((await candidateRow(db, c.id)).reviewerScores).toEqual({ [compIds[0]!]: 4 });
    expect(await ratingsOf(c.id)).toHaveLength(2);
  });

  it("setReviewerScore refuses a person who is not the first rater of a drawn interview, with the message, and writes nothing", async () => {
    const c = await withDraw(true);
    await signInAs(userA.email, userA.id);
    await score(c.id, compIds[0]!, "4");
    await signInAs(userB.email, userB.id);
    const refused = await trySetReviewerScore(c.id, compIds[0]!, fd({ score: "2" }));
    expect(refused).toEqual({ ok: false, error: "This interview is drawn for a blind second rating. Rate it from the second-rating queue." });
    expect(DRAWN_FOR_SECOND_RATING).toBe(refused.error);
    expect(await score(c.id, compIds[0]!, "2")).toBeUndefined();
    expect((await ratingsOf(c.id)).map((r) => r.raterEmail)).toEqual([userA.email]);
    await saveSecondRating(c.id, compIds[0]!, fd({ score: "3" }));
    expect((await ratingsOf(c.id)).some((r) => r.role === "second" && r.raterEmail === userB.email)).toBe(true);
    await signInAs(userA.email, userA.id);
    expect(await trySetReviewerScore(c.id, compIds[1]!, fd({ score: "5" }))).toEqual({ ok: true });
  });

  it("trySaveSecondRating says why a score was not saved, and saveSecondRating still returns nothing", async () => {
    const c = await withDraw(true);
    await signInAs(userA.email, userA.id);
    await score(c.id, compIds[0]!, "4");
    expect(await trySaveSecondRating(c.id, compIds[0]!, fd({ score: "3" }))).toEqual({ ok: false, error: "You rated this interview first, so someone else has to give the second rating." });
    await signInAs(userB.email, userB.id);
    expect(await trySaveSecondRating(c.id, compIds[0]!, fd({ score: "9" }))).toEqual({ ok: false, error: "Choose a score from 1 to 5, or no evidence." });
    expect(await trySaveSecondRating(c.id, "no-such-competency", fd({ score: "3" }))).toEqual({ ok: false, error: "That competency is not part of this interview." });
    expect(await trySaveSecondRating(c.id, compIds[0]!, fd({ score: "3" }))).toEqual({ ok: true });
    expect(await saveSecondRating(c.id, compIds[1]!, fd({ score: "2" }))).toBeUndefined();
    const undrawn = await withDraw(false);
    expect(await trySaveSecondRating(undrawn.id, compIds[0]!, fd({ score: "3" }))).toEqual({ ok: false, error: "This interview is not waiting for a second rating." });
  });

  it("a blind second rater gets no decision, note, other ratings or activity from the export or the comparison (re-check M1)", async () => {
    const c = await withDraw(true);
    await signInAs(userA.email, userA.id);
    await score(c.id, compIds[0]!, "4");
    await db.update(candidates).set({ decision: "shortlist", decisionBy: userA.email, decisionAt: new Date(), note: "first rater's private note" }).where(eq(candidates.id, c.id));
    const job = await jobRow("jobR");
    const first = await exportPacket(c.id);
    expect(first.humanReview.decision).toBe("shortlist");
    expect(first.humanReview.note).toBe("first rater's private note");
    expect((await comparison(db, job, { email: userA.email, userId: userA.id })).rows.find((r) => r.candidate.id === c.id)!.candidate.note).toBe("first rater's private note");
    await signInAs(userB.email, userB.id);
    const blind = await exportPacket(c.id);
    expect(blind.humanReview.decision).toBeNull();
    expect(blind.humanReview.decidedBy).toBeNull();
    expect(blind.humanReview.note).toBeNull();
    expect(blind.humanReview.allRatings).toBeUndefined();
    expect(blind.activity).toEqual([]);
    expect(blind.aiAssessment === null || blind.aiAssessment.withheld !== undefined).toBe(true);
    const row = (await comparison(db, job, viewerB())).rows.find((r) => r.candidate.id === c.id)!;
    expect([row.candidate.decision, row.candidate.decisionBy, row.candidate.decisionAt, row.candidate.note]).toEqual([null, null, null, null]);
    expect(JSON.stringify(blind)).not.toContain("first rater's private note");
  });

  it("comparison rows are narrowed: the candidate carries no reviewerScores", async () => {
    const c = await withDraw(false);
    await db.update(candidates).set({ reviewerScores: { [compIds[0]!]: 5 } }).where(eq(candidates.id, c.id));
    const { rows } = await comparison(db, await jobRow("jobR"), viewerB());
    const row = rows.find((r) => r.candidate.id === c.id)!;
    expect("reviewerScores" in row.candidate).toBe(false);
    expect(JSON.stringify(row)).not.toContain('"reviewerScores"');
  });
});

describe("item 9: a second rater gets no quotes", () => {
  it("getReviewView withholds the quotes from the person who can second-rate, not from the first rater", async () => {
    const c = await withDraw(true);
    await signInAs(userA.email, userA.id);
    await score(c.id, compIds[0]!, "4");
    const first = await getReviewView(db, c.id, viewerA());
    expect(first!.quotesWithheld).toBe(false);
    expect(first!.competencies.every((x) => x.quotes.length > 0)).toBe(true);
    const second = await getReviewView(db, c.id, viewerB());
    expect(second!.canSecondRate).toBe(true);
    expect(second!.quotesWithheld).toBe(true);
    expect(second!.competencies.every((x) => x.quotes.length === 0)).toBe(true);
    expect(JSON.stringify(second)).not.toContain("I led the migration");
    await signInAs(userB.email, userB.id);
    for (const id of compIds) await saveSecondRating(c.id, id, fd({ score: "3" }));
    const after = await getReviewView(db, c.id, viewerB());
    expect(after!.secondRating).toBe("done");
    expect(after!.quotesWithheld).toBe(false);
  });
});

describe("item 6: nothing is written for an erased candidate", () => {
  it("a rating and an AI-view mark written from a stale read after erasure leave no rows", async () => {
    const c = await withDraw(true);
    const stale = await candidateRow(db, c.id);
    await deleteCandidateData(db, c.id, "recruiter", "deleted by recruiter", false);
    await saveRating(db, { candidate: stale, competencyId: compIds[0]!, score: 3, rater: viewerA(), role: "first" });
    await recordAiView(db, c.id, viewerA());
    expect(await ratingsOf(c.id)).toHaveLength(0);
    expect(await db.select().from(aiViews).where(eq(aiViews.candidateId, c.id))).toHaveLength(0);
    expect((await candidateRow(db, c.id)).secondRatingDraw).toBeNull();
  });
});

describe("item 10: the candidate export after a decision", () => {
  async function ratedByBoth() {
    const c = await withDraw(false);
    await signInAs(userA.email, userA.id);
    await score(c.id, compIds[0]!, "4");
    await signInAs(userB.email, userB.id);
    await score(c.id, compIds[1]!, "2");
    return c;
  }

  it("before a decision: no AI scores in Rate first, and only the exporting person's ratings", async () => {
    const c = await ratedByBoth();
    await signInAs(ENV_EMAIL, null);
    const packet = await exportPacket(c.id);
    expect(packet.aiAssessment.withheld).toBeTruthy();
    expect(packet.aiAssessment.band).toBeUndefined();
    expect(packet.humanReview.allRatings).toBeUndefined();
    expect(JSON.stringify(packet.humanReview)).not.toContain(userA.email);
    expect(JSON.stringify(packet.humanReview)).not.toContain(userB.email);
    expect(packet.humanReview.reviewerScores).toEqual({});
  });

  it("once a decision is recorded: the AI assessment and every rater's ledger ratings are included", async () => {
    const c = await ratedByBoth();
    await db.update(candidates).set({ decision: "shortlist", decisionBy: ENV_EMAIL, decisionAt: NOW }).where(eq(candidates.id, c.id));
    await signInAs(ENV_EMAIL, null);
    const packet = await exportPacket(c.id);
    expect(packet.aiAssessment.band).toBe("solid");
    expect(packet.aiAssessment.weightedScore).toBe(3.62);
    expect(packet.aiAssessment.summary).toMatch(/summary/);
    expect(packet.aiAssessment.withheld).toBeUndefined();
    const all = packet.humanReview.allRatings as { raterEmail: string; role: string; competencyId: string; score: number | null; at: string }[];
    expect(all.map((r) => [r.raterEmail, r.role, r.competencyId, r.score]).sort()).toEqual(
      [[userA.email, "first", compIds[0], 4], [userB.email, "first", compIds[1], 2]].sort(),
    );
    expect(all.every((r) => typeof r.at === "string")).toBe(true);
  });
});
