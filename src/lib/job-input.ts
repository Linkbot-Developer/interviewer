import { z } from "zod";
import { LANGUAGES, LENGTHS, SENIORITIES } from "@/lib/branding";
import type { Job } from "@/lib/db/schema";

/** A job's own details, as the New job form and the details form send them. */
export const jobInput = z.object({
  title: z.string().trim().min(2, "Enter a job title").max(120),
  description: z.string().trim().min(30, "Paste the job description (at least a few sentences)").max(20000),
  seniority: z.enum(SENIORITIES),
  lengthMinutes: z.coerce.number().refine((n) => (LENGTHS as readonly number[]).includes(n), "Pick 15, 30 or 45 minutes"),
  language: z.enum(LANGUAGES.map((l) => l.code) as [string, ...string[]]),
});
export type JobDetails = z.infer<typeof jobInput>;

/**
 * Which details may change. A draft has never been published, so nobody was invited against it: everything may change.
 * Once published, the running interview reads the description, level, length and language, so only the title (a label)
 * may change. To change the rest, the job is duplicated, the same way a published guide is corrected.
 */
export const editableDetails = (job: Pick<Job, "status">): readonly (keyof JobDetails)[] => (job.status === "draft" ? jobInput.keyof().options : ["title"]);
