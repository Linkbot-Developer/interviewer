import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { candidates, jobs, reports, type Rating } from "../db/schema";
import { loadSessionJob } from "../stages/guide";
import { loadRatings, recordAiView } from "./ledger";
import { assessmentView, latestOwnRatings, ratingBy, sameRater, type AssessmentView, type Viewer } from "./visibility";

export type ReviewView = AssessmentView & {
  /** This viewer's own latest rating per competency, in either role. Never anyone else's. */
  myRatings: { competencyId: string; score: number | null; role: Rating["role"]; createdAt: Date }[];
  /** Whether this interview was picked for a blind second rating, and whether that is finished. */
  secondRating: "requested" | "done" | null;
  /** True when a second rating is requested and this viewer is not the person who rated first. */
  canSecondRate: boolean;
  /** True while this viewer is doing a blind second rating: every competency's `quotes` is empty and the page shows the transcript only. */
  quotesWithheld: boolean;
  /** When the stored report was written, or null when there is none. */
  preparedAt: Date | null;
};

/**
 * The only way a page may get AI numbers for one candidate. Returns null for an unknown or erased
 * candidate. Records the first time this viewer is shown numbers (see ratings.sawAiAt).
 * `withAi: false` is the review page with the AI assessment closed: `aiVisible` still says whether this viewer may open it,
 * but nothing the AI wrote is returned (no overall view, no AI scores, no quotes) and no view is recorded.
 */
export async function getReviewView(db: Db, candidateId: string, viewer: Viewer, opts: { withAi?: boolean; now?: Date } = {}): Promise<ReviewView | null> {
  const { withAi = true, now = new Date() } = opts;
  const [candidate] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!candidate || candidate.deletedAt) return null;
  const [jobRow] = await db.select().from(jobs).where(eq(jobs.id, candidate.jobId));
  if (!jobRow) return null;
  // This session's own stage: its competencies are the ones rated and shown. A plain session gets the job unchanged.
  const job = await loadSessionJob(db, jobRow, candidate);
  const [reportRow] = await db.select().from(reports).where(eq(reports.candidateId, candidateId));
  const report = reportRow?.report ?? null;
  const all = await loadRatings(db, candidateId);
  // assessmentView and latestOwnRatings both keep only this viewer's rows, so a second rater is blind to the first rater by construction.
  const shown = assessmentView(job, candidate, report, all, viewer);
  const { overall: _overall, ...closed } = shown;
  const view: AssessmentView = withAi ? shown : { ...closed, competencies: closed.competencies.map(({ id, name }) => ({ id, name, quotes: [] })) };
  if (withAi && view.aiVisible && report) await recordAiView(db, candidateId, viewer, now);
  const firstRaters = all.filter((r) => r.role === "first");
  const canSecondRate = candidate.secondRating === "requested" && candidate.status === "completed" && !firstRaters.some((r) => sameRater(ratingBy(r), viewer));
  // A second rater reads the transcript, not the quotes: the AI chose them, and reading them would anchor the second rating.
  const doingSecondRating = candidate.secondRating === "requested" && (canSecondRate || all.some((r) => r.role === "second" && sameRater(ratingBy(r), viewer)));
  return {
    ...view,
    competencies: doingSecondRating ? view.competencies.map((c) => ({ ...c, quotes: [] })) : view.competencies,
    quotesWithheld: doingSecondRating,
    myRatings: [...latestOwnRatings(all, viewer).values()].map((r) => ({ competencyId: r.competencyId, score: r.score, role: r.role, createdAt: r.createdAt })),
    secondRating: candidate.secondRating,
    canSecondRate,
    preparedAt: reportRow?.createdAt ?? null,
  };
}
