"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { idField } from "@/app/dashboard/id-field";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { TIME_FACTORS } from "@/lib/invite";
import { activeEvents } from "@/lib/meetings/calendar";

export type AdjustInviteResult = { ok: true; message: string; calendarNeedsResend: boolean } | { ok: false; error: string };

const refuse = (error: string): AdjustInviteResult => ({ ok: false, error });

const input = z.object({
  candidateId: idField,
  timeFactor: z.coerce.number().refine((n) => (TIME_FACTORS as readonly number[]).includes(n), "Pick a time allowance from the list."),
});

/** Changes the time allowance of an AI invite that was never started. formData: candidateId, timeFactor (100, 125, 150 or 200). */
export async function adjustInvite(_prev: AdjustInviteResult | null, formData: FormData): Promise<AdjustInviteResult> {
  const who = await requireRecruiter();
  const parsed = input.safeParse({ candidateId: formData.get("candidateId") ?? "", timeFactor: String(formData.get("timeFactor") ?? "") || "NaN" });
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? "Check the form and try again.");
  const { candidateId, timeFactor } = parsed.data;

  const db = await getDb();
  const [updated] = await db
    .update(candidates)
    .set({ timeFactor })
    .where(and(eq(candidates.id, candidateId), isNull(candidates.deletedAt), isNull(candidates.tokenConsumedAt), isNull(candidates.startedAt), eq(candidates.status, "invited"), eq(candidates.kind, "ai")))
    .returning({ id: candidates.id, jobId: candidates.jobId });
  if (!updated) {
    const [found] = await db.select({ deletedAt: candidates.deletedAt, kind: candidates.kind }).from(candidates).where(eq(candidates.id, candidateId));
    if (!found || found.deletedAt) return refuse("Invite not found.");
    if (found.kind === "meeting") return refuse("A meeting interview has no extra time to adjust.");
    return refuse("This interview has already started, so it can no longer be adjusted.");
  }
  await audit(db, { actor: who.email, action: "invite_adjusted", candidateId: updated.id, jobId: updated.jobId });
  revalidatePath("/dashboard", "layout");
  const calendarNeedsResend = (await activeEvents(db, updated.id)).length > 0;
  return { ok: true, message: "Adjustment saved.", calendarNeedsResend };
}
