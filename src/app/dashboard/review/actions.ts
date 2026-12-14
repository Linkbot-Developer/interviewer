"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { getRecruiter, requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { REVIEW_MODES, candidates, jobs, reports, type ReviewMode } from "@/lib/db/schema";
import { allCompetencies } from "@/lib/guide/schema";
import { loadSessionGuide } from "@/lib/stages/guide";
import { completeSecondRatingIfFinished, loadRatings, saveRating } from "@/lib/review/ledger";
import { ASSISTED_UNAVAILABLE, ratingBy, reviewGates, reviewPagesLiveAt, sameRater } from "@/lib/review/visibility";

/**
 * Saves one score of a blind second rating. formData: `score` ("1" to "5", or empty for "no evidence").
 * Only for an interview the random draw picked, from someone who did not rate it first.
 */
export async function saveSecondRating(candidateId: string, competencyId: string, formData: FormData): Promise<void> {
  await trySaveSecondRating(candidateId, competencyId, formData);
}

/** Same as `saveSecondRating`, but says what happened, so the form can show the reason a score was not saved. */
export async function trySaveSecondRating(candidateId: string, competencyId: string, formData: FormData): Promise<{ ok: boolean; error?: string }> {
  const who = await requireRecruiter();
  const raw = String(formData.get("score") ?? "");
  const score = raw === "" ? null : Number(raw);
  if (score !== null && (!Number.isInteger(score) || score < 1 || score > 5)) return { ok: false, error: "Choose a score from 1 to 5, or no evidence." };
  const db = await getDb();
  const [row] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!row || row.deletedAt || row.status !== "completed" || row.secondRating !== "requested") return { ok: false, error: "This interview is not waiting for a second rating." };
  const [job] = await db.select().from(jobs).where(eq(jobs.id, row.jobId));
  // The competencies of this interview's own stage (the job's, for a plain session): a stage is not rated on another stage's.
  if (!job || !allCompetencies(await loadSessionGuide(db, job, row)).some((c) => c.id === competencyId)) return { ok: false, error: "That competency is not part of this interview." };
  const rater = { email: who.email, userId: who.userId ?? null };
  // A different person from every first rater of this interview.
  if ((await loadRatings(db, candidateId)).some((r) => r.role === "first" && sameRater(ratingBy(r), rater))) return { ok: false, error: "You rated this interview first, so someone else has to give the second rating." };
  await saveRating(db, { candidate: row, competencyId, score, rater, role: "second" });
  await audit(db, { actor: who.email, action: "second_rating_saved", candidateId, jobId: row.jobId, detail: competencyId });
  const [stored] = await db.select().from(reports).where(eq(reports.candidateId, candidateId));
  await completeSecondRatingIfFinished(db, job, stored?.report ?? null, candidateId, rater);
  revalidatePath(`/dashboard/candidates/${candidateId}`);
  return { ok: true };
}

/** Switches a job between Rate first and Assisted. Administrators only. */
export async function setReviewMode(jobId: string, mode: ReviewMode): Promise<{ ok: boolean; error?: string }> {
  const who = await getRecruiter();
  if (!who || who.role !== "admin") return { ok: false, error: "Only an administrator can change the review mode." };
  if (typeof jobId !== "string" || !(REVIEW_MODES as readonly string[]).includes(mode)) return { ok: false, error: "Unknown review mode." };
  // Assisted needs the build to allow it and the review pages to record when AI numbers are shown. Going back to Rate first is always allowed.
  if (mode === "assisted" && !(reviewGates.assistedAllowed && reviewPagesLiveAt() !== null)) return { ok: false, error: ASSISTED_UNAVAILABLE };
  const db = await getDb();
  const [job] = await db.update(jobs).set({ reviewMode: mode, updatedAt: new Date() }).where(eq(jobs.id, jobId)).returning();
  if (!job) return { ok: false, error: "Job not found." };
  await audit(db, { actor: who.email, action: "review_mode_changed", jobId, detail: mode });
  revalidatePath(`/dashboard/jobs/${jobId}`);
  return { ok: true };
}
