"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates, jobs, settings } from "@/lib/db/schema";
import { sessionMinutes } from "@/lib/interview-event";
import { MAX_EXPIRY_DAYS, parseTiming, slots, timingInputSchema, type TimingInput } from "@/lib/timing";

const DAY = 24 * 3600_000;

export type TimingResult = { ok: true } | { ok: false; error: string };

/**
 * Changes when an AI interview happens, and when its link stops working, after the invite was sent. Only for an
 * interview that has not started, outside a staged job (a stage follows the job's schedule). A picked time is kept
 * when it still fits the new windows; any other change asks the candidate to pick again.
 */
export async function updateInviteTimingAction(candidateId: string, input: { timing: TimingInput; expiresAt: string }): Promise<TimingResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  const now = new Date();
  const [c] = await db.select().from(candidates).where(eq(candidates.id, String(candidateId)));
  if (!c || c.deletedAt || c.cancelledAt) return { ok: false, error: "This invite no longer exists." };
  if (c.status !== "invited") return { ok: false, error: "The interview has started, so its timing can no longer change." };
  if (c.kind !== "ai") return { ok: false, error: "A meeting's time is set in the meeting invitation." };
  if (c.applicationId) return { ok: false, error: "This interview is a stage of a staged job; it follows the job's schedule." };
  const timing = timingInputSchema.safeParse(input?.timing);
  if (!timing.success) return { ok: false, error: "Check the interview time." };
  const expiresAt = new Date(String(input.expiresAt));
  if (Number.isNaN(expiresAt.getTime())) return { ok: false, error: "Pick the date the link stops working." };
  if (expiresAt.getTime() <= now.getTime()) return { ok: false, error: "The link's expiry must be in the future." };
  if (expiresAt.getTime() > now.getTime() + MAX_EXPIRY_DAYS * DAY) return { ok: false, error: `The link can stay open for at most ${MAX_EXPIRY_DAYS} days.` };
  const [job] = await db.select().from(jobs).where(eq(jobs.id, c.jobId));
  if (!job) return { ok: false, error: "This invite no longer exists." };
  const minutes = await sessionMinutes(db, job, c);
  const parsed = parseTiming(timing.data, { now, expiresAt, minutes });
  if ("error" in parsed) return { ok: false, error: parsed.error };
  const keepPick = parsed.timing === "pick" && c.scheduledAt !== null && slots(parsed.pickWindows ?? [], minutes, now.getTime()).includes(c.scheduledAt.getTime());
  const [cfg] = await db.select({ retentionDays: settings.retentionDays }).from(settings).where(eq(settings.id, 1));
  const [row] = await db
    .update(candidates)
    .set({
      timing: parsed.timing,
      scheduledAt: keepPick ? c.scheduledAt : parsed.scheduledAt,
      pickWindows: parsed.pickWindows,
      tokenExpiresAt: expiresAt,
      // The deletion date moves with the link, as when a link is renewed.
      purgeAfter: new Date(expiresAt.getTime() + (cfg?.retentionDays ?? 30) * DAY),
    })
    .where(and(eq(candidates.id, c.id), eq(candidates.status, "invited"), isNull(candidates.deletedAt), isNull(candidates.cancelledAt)))
    .returning({ id: candidates.id });
  if (!row) return { ok: false, error: "The interview has started, so its timing can no longer change." };
  await audit(db, { actor: who.email, action: "invite_timing_updated", candidateId: c.id, jobId: c.jobId, detail: parsed.timing });
  revalidatePath(`/dashboard/jobs/${c.jobId}`);
  revalidatePath("/dashboard/interviews");
  return { ok: true };
}
