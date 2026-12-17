import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, ratings, type Candidate } from "@/lib/db/schema";
import { allCompetencies, type Guide } from "@/lib/guide/schema";
import { templateGuide } from "@/lib/guide/mock";
import { guideForStage } from "@/lib/stages/guide";
import { stagePresets } from "@/lib/stages/presets";
import { candidateRow } from "../helpers/app-db";

const jobBase = { title: "Backend Engineer", description: "APIs.", seniority: "Senior", lengthMinutes: 45 };
export const guide: Guide = templateGuide(jobBase);
export const plan = stagePresets(guide).find((p) => p.id === "three")!.stages;
export const comps = (i: number) => allCompetencies(guideForStage(guide, plan[i]!)).map((c) => c.id);
export const first = { email: "first@example.com", userId: null };
export const blind = { email: "blind@example.com", userId: null };
export const done = { status: "completed" as const, completedAt: new Date() };

export let db: Db;
let n = 0;

/** Opens an in-memory database with the gated three-stage job "job3" and the combined job "jobc". */
export async function openRound2Db() {
  process.env.SESSION_SECRET = "stages-round2-test-secret-0123456789abcd";
  db = await openDb(":memory:");
  await addJob("job3", true);
  await addJob("jobc", false);
}

export async function addJob(id: string, staged: boolean) {
  const now = new Date();
  await db.insert(jobs).values({ id, ...jobBase, title: id, language: "en-US", status: "published", guide, ...(staged ? { stageMode: "gated" as const, stages: plan } : {}), createdAt: now, updatedAt: now });
}

export type Over = Partial<typeof candidates.$inferInsert>;
/** Inserts one session of `jobId`, in application `appId` or none, and returns its row. */
export async function session(jobId: string, appId: string | null, stageIndex: number, over: Over = {}): Promise<Candidate> {
  n += 1;
  const id = `s-${n}`;
  await db.insert(candidates).values({ id, jobId, name: "Pat Lee", email: `pat-${appId ?? id}@example.com`, tokenHash: `h-${n}`, tokenExpiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(Date.now() + n), applicationId: appId, stageIndex, stageId: appId && appId.startsWith("a-g") ? plan[stageIndex]!.id : null, ...over });
  return candidateRow(db, id);
}

/** Inserts a gated application of `plan`, or a combined one, and returns its id; gated ids start "a-g" so `session` gives them a stage id. */
export async function app(jobId: string, mode: "combined" | "gated" = "gated", status: "active" | "rejected" = "active") {
  n += 1;
  const id = `${mode === "gated" ? "a-g" : "a-c"}${n}`;
  await db.insert(applications).values({ id, jobId, mode, stages: mode === "combined" ? null : plan, status, createdAt: new Date() });
  return id;
}

export const rate = (c: Candidate, competencyId: string, raterEmail: string, role: "first" | "second", score: number, at = Date.now()) =>
  db.insert(ratings).values({ id: `r-${c.id}-${competencyId}-${role}-${raterEmail}-${at}`, candidateId: c.id, jobId: c.jobId, competencyId, score, raterEmail, role, createdAt: new Date(at) });
