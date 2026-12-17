import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { loadJob } from "@/lib/db/load";
import { jobs } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import type { Guide } from "@/lib/guide/schema";
import { stagePresets, validateStagePlan } from "./presets";
import { STAGE_MODES, type StageDef, type StageMode, type StageResult } from "./types";

const isMode = (v: unknown): v is StageMode => (STAGE_MODES as readonly string[]).includes(v as string);

/** A new job's mode and plan from createJob's form fields. Unknown values fall back to combined with no plan. */
export function planForNewJob(guide: Guide, mode: unknown, presetId: unknown): { stageMode: StageMode; stages: StageDef[] | null } {
  const stageMode = isMode(mode) ? mode : "combined";
  if (stageMode === "combined") return { stageMode, stages: null };
  const preset = stagePresets(guide).find((p) => p.id === presetId);
  return { stageMode, stages: preset ? preset.stages : null };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Saves a job's mode and stage plan. A published job may change its mode but not its plan. */
export async function saveJobPlan(db: Db, jobId: string, mode: StageMode, stages: StageDef[] | null, actor: string): Promise<StageResult> {
  if (!isMode(mode)) return { ok: false, error: "Pick how the rounds are run." };
  const job = await loadJob(db, jobId);
  if (!job) return { ok: false, error: "Job not found." };
  if (job.status === "published") {
    if (stages !== null && !same(stages, job.stages)) return { ok: false, error: "The stage plan of a published job is locked. Revert it to draft, or copy the job, to change the stages." };
    await db.update(jobs).set({ stageMode: mode, updatedAt: new Date() }).where(eq(jobs.id, jobId));
  } else {
    if (stages !== null) {
      const check = validateStagePlan(job.guide, mode, stages);
      if (!check.ok) return { ok: false, error: check.issues[0] };
    }
    await db.update(jobs).set({ stageMode: mode, stages, updatedAt: new Date() }).where(eq(jobs.id, jobId));
  }
  await audit(db, { actor, action: "guide_saved", jobId, detail: `stage mode ${mode}` });
  return { ok: true };
}
