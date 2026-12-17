"use server";

import { and, eq, isNotNull, isNull, notExists } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { applications, candidates, jobs } from "@/lib/db/schema";
import { editableDetails, jobDetails, jobInput } from "@/lib/job-input";

export type JobActionResult = { ok: true; message: string } | { ok: false; error: string };

const refuse = (error: string): JobActionResult => ({ ok: false, error });
const FIELDS = jobInput.keyof().options;

/**
 * formData: jobId plus any of title, description, seniority, lengthMinutes, language. A field left out keeps its value.
 * Saves the changed fields the job allows and audits their names, never their values.
 */
export async function updateJobDetails(_prev: JobActionResult | null, formData: FormData): Promise<JobActionResult> {
  const who = await requireRecruiter();
  const jobId = String(formData.get("jobId") ?? "");
  const db = await getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) return refuse("Job not found.");

  const current = jobDetails(job);
  const sent = Object.fromEntries(FIELDS.filter((k) => formData.has(k)).map((k) => [k, formData.get(k)]));
  const parsed = jobInput.safeParse({ ...current, ...sent });
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? "Check the form and try again.");

  const changed = FIELDS.filter((k) => parsed.data[k] !== current[k]);
  if (changed.length === 0) return { ok: true, message: "Nothing changed." };
  const allowed = editableDetails(job);
  if (changed.some((k) => !allowed.includes(k))) return refuse("Candidates are interviewed with this job's description, level, length and language, so a published job keeps them. Duplicate the job to change them.");

  const patch = Object.fromEntries(changed.map((k) => [k, parsed.data[k]]));
  const onlyTitle = changed.every((k) => k === "title");
  const [row] = await db
    .update(jobs)
    .set({ ...patch, updatedAt: new Date() })
    .where(onlyTitle ? eq(jobs.id, jobId) : and(eq(jobs.id, jobId), eq(jobs.status, "draft")))
    .returning({ id: jobs.id });
  if (!row) return refuse("The job was published while you were editing. Reload the page and try again.");
  await audit(db, { actor: who.email, action: "job_updated", jobId, detail: changed.join(", ") });
  revalidatePath(`/dashboard/jobs/${jobId}`);
  revalidatePath("/dashboard");
  return { ok: true, message: "Details saved." };
}

/** Archives a job, closing it to new candidates while sent links keep working, or restores it. */
export async function setJobArchived(jobId: string, archived: boolean): Promise<JobActionResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  const [row] = await db
    .update(jobs)
    .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
    .where(and(eq(jobs.id, String(jobId)), archived ? isNull(jobs.archivedAt) : isNotNull(jobs.archivedAt)))
    .returning({ id: jobs.id });
  if (!row) {
    const [found] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, String(jobId)));
    return found ? { ok: true, message: archived ? "The job is already archived." : "The job is not archived." } : refuse("Job not found.");
  }
  await audit(db, { actor: who.email, action: archived ? "job_archived" : "job_restored", jobId: row.id });
  revalidatePath(`/dashboard/jobs/${row.id}`);
  revalidatePath("/dashboard");
  return { ok: true, message: archived ? "Job archived. Nobody new can be invited." : "Job restored." };
}

/** Deletes a job in one statement, only when it has no candidate row (erased ones included) and no application. */
export async function deleteJob(jobId: string): Promise<JobActionResult> {
  const who = await requireRecruiter();
  const db = await getDb();
  const id = String(jobId);
  const [gone] = await db
    .delete(jobs)
    .where(and(eq(jobs.id, id), notExists(db.select({ id: candidates.id }).from(candidates).where(eq(candidates.jobId, id))), notExists(db.select({ id: applications.id }).from(applications).where(eq(applications.jobId, id)))))
    .returning({ id: jobs.id, title: jobs.title });
  if (!gone) {
    const [found] = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, id));
    return refuse(found ? "Candidates were invited to this job, so it cannot be deleted. Archive it instead." : "Job not found.");
  }
  await audit(db, { actor: who.email, action: "job_deleted", jobId: gone.id, detail: gone.title });
  revalidatePath("/dashboard");
  return { ok: true, message: "Job deleted." };
}
