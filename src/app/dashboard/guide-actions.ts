"use server";

import { count, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { guideIssues, guideSchema } from "@/lib/guide/schema";
import { newId } from "@/lib/ids";

export async function saveGuide(jobId: string, guideInput: unknown, publish: boolean): Promise<{ ok: boolean; issues: string[] }> {
  const who = await requireRecruiter();
  const db = await getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) return { ok: false, issues: ["Job not found."] };
  if (job.status === "published") return { ok: false, issues: ["A published guide is locked. Revert to draft to edit it."] };

  const parsed = guideSchema.safeParse(guideInput);
  if (!parsed.success) return { ok: false, issues: guideIssues(guideInput, job.lengthMinutes) };
  const issues = guideIssues(parsed.data, job.lengthMinutes);
  if (publish && issues.length > 0) return { ok: false, issues };

  await db
    .update(jobs)
    .set({ guide: parsed.data, status: publish ? "published" : "draft", updatedAt: new Date() })
    .where(eq(jobs.id, jobId));
  await audit(db, { actor: who.email, action: publish ? "guide_published" : "guide_saved", jobId });
  revalidatePath(`/dashboard/jobs/${jobId}`);
  return { ok: true, issues: publish ? [] : issues };
}

/** Reverts a published guide to draft, unless candidates were already invited against it. */
export async function unpublishJob(jobId: string) {
  const who = await requireRecruiter();
  const db = await getDb();
  const [used] = await db.select({ n: count() }).from(candidates).where(eq(candidates.jobId, jobId));
  if ((used?.n ?? 0) > 0) return;
  await db.update(jobs).set({ status: "draft", updatedAt: new Date() }).where(eq(jobs.id, jobId));
  await audit(db, { actor: who.email, action: "guide_unpublished", jobId });
  revalidatePath(`/dashboard/jobs/${jobId}`);
}

/** Copies a job and its guide into a new draft. */
export async function duplicateJob(jobId: string) {
  const who = await requireRecruiter();
  const db = await getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) return;
  const id = newId();
  const now = new Date();
  await db.insert(jobs).values({ ...job, id, title: `${job.title} (copy)`.slice(0, 120), status: "draft", archivedAt: null, createdAt: now, updatedAt: now });
  await audit(db, { actor: who.email, action: "job_created", jobId: id, detail: `copied from ${job.title}` });
  redirect(`/dashboard/jobs/${id}`);
}
