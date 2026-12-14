import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, type Candidate } from "@/lib/db/schema";
import type { Guide } from "@/lib/guide/schema";
import type { StageDef } from "./types";

type Application = typeof applications.$inferSelect;

// The stage-scoped guide (design-v2 D5, a3 F3). Every consumer of a job's guide and length gets them through here, so a stage's
// interview, scorecard, rating form and time limits all describe the stage the session belongs to and nothing else.
// A combined, single-stage or legacy session gets the job back untouched (same object), so its behaviour cannot change.

type PlanApp = Pick<Application, "mode" | "stages"> | null | undefined;
type StageRow = Pick<Candidate, "stageId" | "stageIndex" | "applicationId">;

/** True when the application has more than one stage. Anything else (no application, no plan, one stage) is a plain session. */
export const hasStages = (app: PlanApp): app is Pick<Application, "mode" | "stages"> & { stages: StageDef[] } => Boolean(app && app.mode !== "combined" && app.stages && app.stages.length > 1);

/** The stage plan entry of a session: by stage id, then by index. Null for a plain session. */
export function stageOfSession(app: PlanApp, candidate: Pick<Candidate, "stageId" | "stageIndex">): StageDef | null {
  if (!hasStages(app)) return null;
  return app.stages.find((s) => candidate.stageId !== null && s.id === candidate.stageId) ?? app.stages[candidate.stageIndex] ?? null;
}

/**
 * The guide of one stage: that stage's rounds (in guide order) and so the competencies they carry. Round ids the guide
 * does not have are ignored. A stage that matches no round returns the whole guide, never an empty interview.
 */
export function guideForStage(guide: Guide, stage: Pick<StageDef, "roundIds">): Guide {
  const own = new Set(stage.roundIds);
  const rounds = guide.rounds.filter((r) => own.has(r.id));
  return rounds.length === 0 ? guide : { ...guide, rounds };
}

/** The guide a session is run, scored and rated against. For a plain session: the job's guide itself. */
export function sessionGuide(job: { guide: Guide }, candidate: Pick<Candidate, "stageId" | "stageIndex">, app: PlanApp): Guide {
  const stage = stageOfSession(app, candidate);
  return stage ? guideForStage(job.guide, stage) : job.guide;
}

/**
 * The job as this session sees it: the stage's guide and the stage's length. A plain session gets the very same object.
 * Projecting twice gives the same result, so a caller may project defensively.
 */
export function sessionJob<J extends { guide: Guide; lengthMinutes: number }>(job: J, candidate: Pick<Candidate, "stageId" | "stageIndex">, app: PlanApp): J {
  const stage = stageOfSession(app, candidate);
  if (!stage) return job;
  return { ...job, guide: guideForStage(job.guide, stage), lengthMinutes: stage.lengthMin > 0 ? stage.lengthMin : job.lengthMinutes };
}

/** `sessionJob` for a caller that has only the database and the session row. */
export async function loadSessionJob<J extends { guide: Guide; lengthMinutes: number }>(db: Db, job: J, candidate: StageRow): Promise<J> {
  if (!candidate.applicationId) return job;
  const [app] = await db.select({ mode: applications.mode, stages: applications.stages }).from(applications).where(eq(applications.id, candidate.applicationId));
  return sessionJob(job, candidate, app);
}

/** `sessionGuide` for a caller that has only the database and the session row. A plain session gets the job's guide itself. */
export async function loadSessionGuide(db: Db, job: { guide: Guide }, candidate: StageRow): Promise<Guide> {
  if (!candidate.applicationId) return job.guide;
  const [app] = await db.select({ mode: applications.mode, stages: applications.stages }).from(applications).where(eq(applications.id, candidate.applicationId));
  return sessionGuide(job, candidate, app);
}

/** The job as the session sees it, plus the session's place in its application. One read of the application row. */
export async function loadSessionContext<J extends { guide: Guide; lengthMinutes: number }>(
  db: Db,
  job: J,
  candidate: StageRow,
): Promise<{ job: J; stage: StageRef | null; app: PlanApp }> {
  if (!candidate.applicationId) return { job, stage: null, app: null };
  const [app] = await db.select({ mode: applications.mode, stages: applications.stages }).from(applications).where(eq(applications.id, candidate.applicationId));
  return { job: sessionJob(job, candidate, app), stage: stageRefOf(app, candidate), app };
}

/** Where a session sits in its application, for the prompt and the closing line. Null for a plain session. */
export type StageRef = { n: number; m: number; title: string };

export function stageRefOf(app: PlanApp, candidate: Pick<Candidate, "stageId" | "stageIndex">): StageRef | null {
  const stage = stageOfSession(app, candidate);
  if (!stage || !hasStages(app)) return null;
  const n = app.stages.indexOf(stage) + 1;
  return { n, m: app.stages.length, title: stage.title };
}
