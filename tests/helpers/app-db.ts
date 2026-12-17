import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";

export const tempDbFile = (prefix: string) => path.join(mkdtempSync(path.join(tmpdir(), `interviewer-${prefix}-`)), "test.db");

/** Inserts the published job "job1" with a template guide. */
export async function seedJob(db: Db, { description = "React.", at = new Date() } = {}) {
  const job = { title: "Senior Frontend Engineer", description, seniority: "Senior", lengthMinutes: 15 };
  await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: templateGuide(job), createdAt: at, updatedAt: at });
}

export const candidateRow = async (db: Db, id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;
