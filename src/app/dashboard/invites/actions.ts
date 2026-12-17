"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { regenerateInviteAction, type InviteResult } from "@/app/dashboard/actions";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { TIME_FACTORS, editUnusedInvite, voidUnusedInvite } from "@/lib/invite";
import { activeEvents, cancelInvitations } from "@/lib/meetings/calendar";
import { deleteCandidateData } from "@/lib/retention";

export type AdjustInviteResult = { ok: true; message: string; calendarNeedsResend: boolean } | { ok: false; error: string };

const refuse = (error: string): AdjustInviteResult => ({ ok: false, error });

const input = z.object({
  candidateId: z.string().trim().min(1).max(64),
  timeFactor: z.coerce.number().refine((n) => (TIME_FACTORS as readonly number[]).includes(n), "Pick a time allowance from the list."),
});

/**
 * formData: candidateId, timeFactor (100, 125, 150 or 200).
 *
 * Changes extra time on an AI invite whose link has not been used.
 * An interview that was reopened is invited again but has a start time, so it is refused like a started one.
 * The audit entry names the invite and the person who changed it, and carries no detail:
 * what was adjusted is not written to the log.
 */
export async function adjustInvite(_prev: AdjustInviteResult | null, formData: FormData): Promise<AdjustInviteResult> {
  const who = await requireRecruiter();
  const parsed = input.safeParse({ candidateId: formData.get("candidateId") ?? "", timeFactor: String(formData.get("timeFactor") ?? "") || "NaN" });
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? "Check the form and try again.");
  const { candidateId, timeFactor } = parsed.data;

  const db = await getDb();
  // One conditional write: an invite that starts between a check and this write is not changed.
  const [updated] = await db
    .update(candidates)
    .set({ timeFactor })
    // startedAt: a reopened interview is "invited" with its link unused again, but it has been started once.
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
  // The calendar event's end time and text were set when it was sent; the link in it is not stored, so it cannot be rebuilt here.
  const calendarNeedsResend = (await activeEvents(db, updated.id)).length > 0;
  return { ok: true, message: "Adjustment saved.", calendarNeedsResend };
}

export type UpdateInviteeResult = { ok: true; message: string; link?: Extract<InviteResult, { ok: true }> } | { ok: false; error: string };

const inviteeInput = z.object({
  candidateId: z.string().trim().min(1).max(64),
  name: z.string().trim().min(2, "Enter the candidate's name").max(120),
  email: z.string().trim().max(200).pipe(z.email("Enter a valid email")),
});

/**
 * formData: candidateId, name, email. Changes an invitee's name or email while their invite is unused, on every session of
 * their application. A new email gets a new link, because the old one went to the old address: that link is voided in the
 * same write, calendar invitations sent to the old address are cancelled, and a fresh link is returned to copy. The audit
 * row names the fields that changed, never their values.
 */
export async function updateInvitee(_prev: UpdateInviteeResult | null, formData: FormData): Promise<UpdateInviteeResult> {
  const who = await requireRecruiter();
  const parsed = inviteeInput.safeParse({ candidateId: formData.get("candidateId") ?? "", name: formData.get("name") ?? "", email: formData.get("email") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const { candidateId, name, email } = parsed.data;

  const db = await getDb();
  const [row] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!row || row.deletedAt) return { ok: false, error: "Invite not found." };
  const emailChanged = row.email.trim().toLowerCase() !== email.toLowerCase();
  const changed = [row.name !== name && "name", row.email !== email && "email"].filter((f): f is string => Boolean(f));
  if (changed.length === 0) return { ok: true, message: "Nothing changed." };

  const updated = await editUnusedInvite(db, row, { name, email, voidLink: emailChanged });
  if (updated.length === 0) return { ok: false, error: "This interview has already started, so the name and email can no longer be changed." };
  await audit(db, { actor: who.email, action: "invite_updated", candidateId: row.id, jobId: row.jobId, detail: changed.join(", ") });
  revalidatePath("/dashboard", "layout");
  if (!emailChanged) return { ok: true, message: "Details saved." };

  // Invitations sent to the old address carry the old link and the old address: withdraw them.
  let calendarFailed = 0;
  for (const u of updated) calendarFailed += await cancelInvitations(db, u.id, who.email, { realId: true });
  // Only the first live stage of a person who has not started holds a link (later stages are handed out on Advance).
  const linkRow = updated.filter((u) => !u.cancelledAt).sort((a, b) => a.stageIndex - b.stageIndex)[0];
  const fresh = linkRow ? await regenerateInviteAction(linkRow.id) : null;
  const calendarNote = calendarFailed > 0 ? " A calendar invitation to the old address could not be cancelled yet; it is retried automatically." : "";
  if (!fresh?.ok) return { ok: true, message: `Details saved. The old link no longer works. Use Get new link to make one for the new address.${calendarNote}` };
  return { ok: true, message: `Details saved. The old link no longer works: send this new link to the new address.${calendarNote}`, link: fresh };
}

/**
 * Withdraws an invite nobody has used: the link is voided first, in one conditional write (so a candidate cannot start in
 * between), then the person's details are erased by the same erasure as any deletion. A tombstone and the audit trail stay,
 * under a pseudonym. A candidate who has started is deleted from their own page instead.
 */
export async function withdrawInvite(candidateId: string): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const who = await requireRecruiter();
  const db = await getDb();
  const [row] = await db.select().from(candidates).where(eq(candidates.id, String(candidateId)));
  if (!row || row.deletedAt) return { ok: false, error: "Invite not found." };
  const voided = await voidUnusedInvite(db, row);
  if (voided.length === 0) return { ok: false, error: "This interview has already started. Delete the candidate's data from their page instead." };
  await audit(db, { actor: who.email, action: "invite_withdrawn", candidateId: row.id, jobId: row.jobId });
  await deleteCandidateData(db, row.id, who.email, "invite withdrawn by recruiter");
  revalidatePath("/dashboard", "layout");
  return { ok: true, message: "Invite withdrawn. The link no longer works and the candidate's details are deleted." };
}
