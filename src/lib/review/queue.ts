import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../db";
import { candidates, jobs, ratings } from "../db/schema";
import { loadStageLabels, type StageLabel } from "../stages/rollup";
import { ratingBy, sameRater, type Viewer } from "./visibility";

export type SecondRatingItem = {
  candidateId: string;
  candidateName: string;
  jobId: string;
  jobTitle: string;
  completedAt: Date | null;
  stage?: StageLabel;
};

/** Interviews waiting for a blind second rating that this person may do: requested, completed, and not rated by them first. */
export async function secondRatingQueue(db: Db, viewer: Viewer): Promise<SecondRatingItem[]> {
  const waiting = await db
    .select({ id: candidates.id, name: candidates.name, jobId: candidates.jobId, jobTitle: jobs.title, completedAt: candidates.completedAt, applicationId: candidates.applicationId, stageId: candidates.stageId, stageIndex: candidates.stageIndex })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(and(eq(candidates.secondRating, "requested"), eq(candidates.status, "completed"), isNull(candidates.deletedAt)));
  if (waiting.length === 0) return [];
  const labels = await loadStageLabels(db, waiting);
  const firstRatings = await db
    .select({ candidateId: ratings.candidateId, raterEmail: ratings.raterEmail, raterUserId: ratings.raterUserId })
    .from(ratings)
    .where(and(inArray(ratings.candidateId, waiting.map((w) => w.id)), eq(ratings.role, "first")));
  const ratedFirst = new Set(firstRatings.filter((r) => sameRater(ratingBy(r), viewer)).map((r) => r.candidateId));
  return waiting
    .filter((w) => !ratedFirst.has(w.id))
    .map((w) => {
      const stage = labels.get(w.id);
      return { candidateId: w.id, candidateName: w.name, jobId: w.jobId, jobTitle: w.jobTitle, completedAt: w.completedAt, ...(stage ? { stage } : {}) };
    });
}
