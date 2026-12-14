import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../db";
import { candidates, jobs } from "../db/schema";
import { loadStageLabels, type StageLabel } from "../stages/rollup";
import { loadRatings } from "./ledger";
import { ratingBy, sameRater, type Viewer } from "./visibility";

export type SecondRatingItem = {
  candidateId: string;
  candidateName: string;
  jobId: string;
  jobTitle: string;
  completedAt: Date | null;
  /** Which stage this interview is, when its application has stages. Number and title only: never how many stages there are. */
  stage?: StageLabel;
};

/**
 * Interviews waiting for a blind second rating that this person may do: requested, not finished,
 * and not rated by them as first rater. Carries nothing from the first rater.
 */
export async function secondRatingQueue(db: Db, viewer: Viewer): Promise<SecondRatingItem[]> {
  const waiting = await db
    .select({ id: candidates.id, name: candidates.name, jobId: candidates.jobId, jobTitle: jobs.title, completedAt: candidates.completedAt, applicationId: candidates.applicationId, stageId: candidates.stageId, stageIndex: candidates.stageIndex })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(and(eq(candidates.secondRating, "requested"), eq(candidates.status, "completed"), isNull(candidates.deletedAt)));
  const labels = await loadStageLabels(db, waiting);
  const out: SecondRatingItem[] = [];
  for (const w of waiting) {
    const rows = await loadRatings(db, w.id);
    if (rows.some((r) => r.role === "first" && sameRater(ratingBy(r), viewer))) continue;
    const stage = labels.get(w.id);
    // The key exists only for a stage session, so a plain session's item has exactly the keys it always had.
    out.push({ candidateId: w.id, candidateName: w.name, jobId: w.jobId, jobTitle: w.jobTitle, completedAt: w.completedAt, ...(stage ? { stage } : {}) });
  }
  return out;
}
