"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { getRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { recordingReadiness } from "@/lib/recording/availability";

/**
 * Administrators only. Turning recording on needs everything recordingReadiness checks, legal sign-off first; turning it
 * off is always allowed. A candidate who already joined keeps what they agreed to (candidates.recording is frozen at Join);
 * the change applies to candidates who join after it, whose notice says so.
 */
export async function setRecordSession(jobId: string, on: boolean): Promise<{ ok: boolean; error?: string }> {
  const who = await getRecruiter();
  if (!who || who.role !== "admin") return { ok: false, error: "Only an administrator can change interview recording." };
  if (typeof jobId !== "string" || typeof on !== "boolean") return { ok: false, error: "Invalid request." };
  if (on) {
    const r = recordingReadiness();
    if (!r.ready) return { ok: false, error: `Recording cannot be turned on yet: ${r.missing.join("; ")}.` };
  }
  const db = await getDb();
  const [job] = await db.update(jobs).set({ recordSession: on, updatedAt: new Date() }).where(eq(jobs.id, jobId)).returning({ id: jobs.id });
  if (!job) return { ok: false, error: "Job not found." };
  await audit(db, { actor: who.email, action: "recording_setting_changed", jobId, detail: on ? "on" : "off" });
  revalidatePath(`/dashboard/jobs/${jobId}`);
  return { ok: true };
}
