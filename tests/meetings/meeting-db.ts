import { openDb } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { tempDbFile } from "../helpers/app-db";

/** Opens a throwaway database holding the published job "job1", a 30 minute Finance Lead role. */
export async function openMeetingDb(prefix: string, description: string, at = new Date()) {
  const db = await openDb(`file:${tempDbFile(prefix)}`);
  const job = { title: "Finance Lead", description, seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: templateGuide(job), createdAt: at, updatedAt: at });
  return db;
}
