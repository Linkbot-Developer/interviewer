"use server";

import { eq } from "drizzle-orm";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { REPORT_ERRORS, ensureReport } from "@/lib/report/generate";
import { getReviewView } from "@/lib/review/view";

/** ready: show it. pending: someone else's run is writing it; ask again shortly. failed and refused carry the reason in words. */
export type AssessmentAnswer = { state: "ready" | "pending" } | { state: "failed" | "refused"; error: string };

/**
 * A reviewer's "Show AI assessment" (or Regenerate, or Try again). The model is called only here, and only when no assessment is
 * stored or `regenerate` asks for a new one; a stored assessment is reused by every later visit and every other reviewer.
 * It follows the review rule: a person who may not see the AI's assessment yet (Rate first before scoring every competency,
 * or the blind second rater) cannot have one written either. Safe to call again: while another run holds the claim it
 * answers "pending" without starting a second one.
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
