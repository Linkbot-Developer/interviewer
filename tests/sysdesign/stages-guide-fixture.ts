import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs } from "@/lib/db/schema";
import { allCompetencies, type Guide } from "@/lib/guide/schema";
import { templateGuide } from "@/lib/guide/mock";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite } from "@/lib/invite";
import { guideForStage } from "@/lib/stages/guide";
import { stagePresets } from "@/lib/stages/presets";
import type { StageDef } from "@/lib/stages/types";
import { candidateRow } from "../helpers/app-db";

export const MIN = 60_000;
const jobBase = { title: "Senior Frontend Engineer", description: "We build a design system in React and TypeScript.", seniority: "Senior", lengthMinutes: 45 };
export const guide: Guide = templateGuide(jobBase);
export const three = stagePresets(guide).find((p) => p.id === "three")!.stages;
export const two = stagePresets(guide).find((p) => p.id === "two")!.stages;
export const compIds = (g: Guide) => allCompetencies(g).map((c) => c.id);
export const stageComps = (stage: StageDef) => compIds(guideForStage(guide, stage));

/** Opens an in-memory database holding the published job "job1" with `guide`, and returns it with the job row. */
export async function openGuideDb() {
  process.env.SESSION_SECRET = "stages-guide-test-secret-0123456789abcdef";
  process.env.ALLOW_DEMO_MODE = "true";
  const db = await openDb(":memory:");
  const now = new Date();
  await db.insert(jobs).values({ id: "job1", ...jobBase, language: "en-US", status: "published", guide, createdAt: now, updatedAt: now });
  const jobRow = (await db.select().from(jobs).where(eq(jobs.id, "job1")))[0]!;
  return { db, jobRow };
}

type SessionOpts = { mode?: "combined" | "gated" | "scheduled"; started?: boolean; state?: ReturnType<typeof initialState> };

/** Returns `session(plan, stageIndex, opts)`, which invites a session at `stageIndex` of a new application with `plan`, proceeds every earlier stage and starts it unless `started` is false. */
export function sessionMaker(db: Db) {
  let n = 0;
  return async function session(plan: StageDef[] | null, stageIndex = 0, opts: SessionOpts = {}) {
    n += 1;
    const appId = `app-${n}`;
    await db.insert(applications).values({ id: appId, jobId: "job1", mode: opts.mode ?? (plan && plan.length > 1 ? "gated" : "combined"), stages: plan, status: "active", createdAt: new Date() });
    const { candidate, token } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: `sam${n}@example.com`, ttlDays: 7 });
    await db.update(candidates).set({ applicationId: appId, stageIndex, stageId: plan?.[stageIndex]?.id ?? null }).where(eq(candidates.id, candidate.id));
    for (let i = 0; i < stageIndex; i++) {
      await db.insert(candidates).values({ id: `pre-${n}-${i}`, jobId: "job1", name: "Sam Lee", email: `sam${n}@example.com`, tokenHash: `pre-hash-${n}-${i}`, tokenExpiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(), applicationId: appId, stageIndex: i, stageId: plan?.[i]?.id ?? null, status: "completed", decision: "proceed" });
    }
    if (opts.started === false) return candidateRow(db, candidate.id);
    const started = await consumeInvite(db, token, { state: opts.state ?? initialState(), now: new Date(Date.now() - MIN) });
    if (!started.ok) throw new Error("could not start");
    return started.candidate;
  };
}
