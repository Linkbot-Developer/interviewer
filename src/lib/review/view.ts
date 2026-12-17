import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { candidates, jobs, reports, type Rating } from "../db/schema";
import { loadSessionJob } from "../stages/guide";
import { hasRated, loadRatings, recordAiView } from "./ledger";
import { assessmentView, latestOwnRatings, type AssessmentView, type Viewer } from "./visibility";

export type ReviewView = AssessmentView & {
  myRatings: { competencyId: string; score: number | null; role: Rating["role"]; createdAt: Date }[];
  secondRating: "requested" | "done" | null;
  canSecondRate: boolean;
  quotesWithheld: boolean;
  preparedAt: Date | null;
};

function withoutAi({ overall: _overall, ...rest }: AssessmentView): AssessmentView {
  return { ...rest, competencies: rest.competencies.map(({ id, name }) => ({ id, name, quotes: [] })) };
}

/**
 * The review data this viewer may see for one candidate, or null for an unknown or erased candidate.
 * Records the first time the viewer is shown AI numbers. `withAi: false` returns nothing the AI wrote and records no view.
 */
export async function getReviewView(db: Db, candidateId: string, viewer: Viewer, opts: { withAi?: boolean; now?: Date } = {}): Promise<ReviewView | null> {
  const { withAi = true, now = new Date() } = opts;
  const [candidate] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!candidate || candidate.deletedAt) return null;
  const [jobRow] = await db.select().from(jobs).where(eq(jobs.id, candidate.jobId));
  if (!jobRow) return null;
  const job = await loadSessionJob(db, jobRow, candidate);
  const [reportRow] = await db.select().from(reports).where(eq(reports.candidateId, candidateId));
  const report = reportRow?.report ?? null;
  const all = await loadRatings(db, candidateId);
  const shown = assessmentView(job, candidate, report, all, viewer);
  const view = withAi ? shown : withoutAi(shown);
  if (withAi && view.aiVisible && report) await recordAiView(db, candidateId, viewer, now);
  const requested = candidate.secondRating === "requested";
  const canSecondRate = requested && candidate.status === "completed" && !hasRated(all, viewer, "first");
  const doingSecondRating = requested && (canSecondRate || hasRated(all, viewer, "second"));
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
