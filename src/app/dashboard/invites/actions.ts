"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { TIME_FACTORS } from "@/lib/invite";
import { activeEvents } from "@/lib/meetings/calendar";

export type AdjustInviteResult = { ok: true; message: string; calendarNeedsResend: boolean } | { ok: false; error: string };

const refuse = (error: string): AdjustInviteResult => ({ ok: false, error });

const input = z.object({
  candidateId: z.string().trim().min(1).max(64),
  timeFactor: z.coerce.number().refine((n) => (TIME_FACTORS as readonly number[]).includes(n), "Pick a time allowance from the list."),
});

/**
 * formData: candidateId, timeFactor (100, 125, 150 or 200), allowText ("true" or "on" allows typed answers,
 * "false" turns them off; a missing field leaves the setting as it is, so a form that omits it cannot switch
 * typed answers off by accident. A browser leaves an unchecked box out, so the form must send "false" itself).
 *
 * Changes extra time and typed-answer permission on an AI invite whose link has not been used.
 * An interview that was reopened is invited again but has a start time, so it is refused like a started one.
 * The audit entry names the invite and the person who changed it, and carries no detail:
 * what was adjusted is not written to the log.
 */
export async function adjustInvite(_prev: AdjustInviteResult | null, formData: FormData): Promise<AdjustInviteResult> {
  const who = await requireRecruiter();
  const parsed = input.safeParse({ candidateId: formData.get("candidateId") ?? "", timeFactor: String(formData.get("timeFactor") ?? "") || "NaN" });
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? "Check the form and try again.");
  // undefined = the field was not sent: leave typed answers as they are.
  const allowRaw = formData.get("allowText");
  let allowText: boolean | undefined;
  if (allowRaw !== null) {
    const value = String(allowRaw);
    if (value === "true" || value === "on") allowText = true;
    else if (value === "false") allowText = false;
    else return refuse("Check the typed answers setting and try again.");
  }
  const { candidateId, timeFactor } = parsed.data;

  const db = await getDb();
  // One conditional write: an invite that starts between a check and this write is not changed.
  const [updated] = await db
    .update(candidates)
    .set(allowText === undefined ? { timeFactor } : { timeFactor, allowText })
    // startedAt: a reopened interview is "invited" with its link unused again, but it has been started once.
    .where(and(eq(candidates.id, candidateId), isNull(candidates.deletedAt), isNull(candidates.tokenConsumedAt), isNull(candidates.startedAt), eq(candidates.status, "invited"), eq(candidates.kind, "ai")))
    .returning({ id: candidates.id, jobId: candidates.jobId });
  if (!updated) {
    const [found] = await db.select({ deletedAt: candidates.deletedAt, kind: candidates.kind }).from(candidates).where(eq(candidates.id, candidateId));
    if (!found || found.deletedAt) return refuse("Invite not found.");
    if (found.kind === "meeting") return refuse("A meeting interview has no extra time or typed answers to adjust.");
    return refuse("This interview has already started, so it can no longer be adjusted.");
  }
  await audit(db, { actor: who.email, action: "invite_adjusted", candidateId: updated.id, jobId: updated.jobId });
  revalidatePath("/dashboard", "layout");
  // The calendar event's end time and text were set when it was sent; the link in it is not stored, so it cannot be rebuilt here.
  const calendarNeedsResend = (await activeEvents(db, updated.id)).length > 0;
  return { ok: true, message: "Adjustment saved.", calendarNeedsResend };
}
