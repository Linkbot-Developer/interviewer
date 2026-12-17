"use server";

import { eq } from "drizzle-orm";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { REPORT_ERRORS, ensureReport } from "@/lib/report/generate";
import { getReviewView } from "@/lib/review/view";

export type AssessmentAnswer = { state: "ready" | "pending" } | { state: "failed" | "refused"; error: string };

/**
 * Makes sure the candidate's AI assessment is stored, generating it only when none is stored or `regenerate` is set.
 * Refused for a reviewer who may not see the AI assessment yet.
 */
export async function requestAssessment(candidateId: string, regenerate = false): Promise<AssessmentAnswer> {
  const who = await requireRecruiter();
  const db = await getDb();
  const view = await getReviewView(db, candidateId, { email: who.email, userId: who.userId ?? null }, { withAi: false });
  if (!view) return { state: "refused", error: "This candidate's data is no longer here. Reload the page." };
  if (!view.aiVisible) {
    return view.canSecondRate
      ? { state: "refused", error: "You are giving a blind second rating, so the AI's assessment stays hidden until you finish." }
      : { state: "refused", error: "Score every competency first. The AI's assessment opens after that." };
  }
  const outcome = await ensureReport(db, candidateId, { actor: who.email, regenerate });
  if (outcome === "ready" || outcome === "pending") return { state: outcome };
  if (outcome === "gone") return { state: "refused", error: "The interview changed while you were looking at it. Reload the page." };
  const [row] = await db.select({ reportError: candidates.reportError }).from(candidates).where(eq(candidates.id, candidateId));
  return { state: "failed", error: REPORT_ERRORS[row?.reportError ?? "failed"] ?? REPORT_ERRORS.failed };
}
