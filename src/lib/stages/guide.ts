import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, type Candidate } from "@/lib/db/schema";
import type { Guide } from "@/lib/guide/schema";
import type { StageDef } from "./types";

// The stage-scoped view of a job's guide and length. A plain session (no application, combined or one stage) gets the job back as is.

type Application = typeof applications.$inferSelect;
export type PlanApp = Pick<Application, "mode" | "stages"> | null | undefined;
type SessionPlace = Pick<Candidate, "stageId" | "stageIndex">;
type StageRow = SessionPlace & Pick<Candidate, "applicationId">;
type SessionJobShape = { guide: Guide; lengthMinutes: number };

/** Where a session sits in its application. */
export type StageRef = { n: number; m: number; title: string };

/** True when the application is not combined and its plan has more than one stage. */
export const hasStages = (app: PlanApp): app is Pick<Application, "mode" | "stages"> & { stages: StageDef[] } => Boolean(app && app.mode !== "combined" && app.stages && app.stages.length > 1);

export const stageTitle = (def: StageDef | undefined, index: number): string => def?.title ?? `Stage ${index + 1}`;

/** The stage plan entry of a session: by stage id, then by index. Null for a plain session. */
export function stageOfSession(app: PlanApp, candidate: SessionPlace): StageDef | null {
  if (!hasStages(app)) return null;
  return app.stages.find((s) => candidate.stageId !== null && s.id === candidate.stageId) ?? app.stages[candidate.stageIndex] ?? null;
}

/** The guide narrowed to the stage's rounds, in guide order. A stage that matches no round gets the whole guide. */
export function guideForStage(guide: Guide, stage: Pick<StageDef, "roundIds">): Guide {
  const own = new Set(stage.roundIds);
  const rounds = guide.rounds.filter((r) => own.has(r.id));
  return rounds.length === 0 ? guide : { ...guide, rounds };
}

export function sessionGuide(job: { guide: Guide }, candidate: SessionPlace, app: PlanApp): Guide {
  const stage = stageOfSession(app, candidate);
  return stage ? guideForStage(job.guide, stage) : job.guide;
}

/** The job with the stage's guide and the stage's length. Idempotent. */
export function sessionJob<J extends SessionJobShape>(job: J, candidate: SessionPlace, app: PlanApp): J {
  const stage = stageOfSession(app, candidate);
  if (!stage) return job;
  return { ...job, guide: guideForStage(job.guide, stage), lengthMinutes: stage.lengthMin > 0 ? stage.lengthMin : job.lengthMinutes };
}

export function stageRefOf(app: PlanApp, candidate: SessionPlace): StageRef | null {
  const stage = stageOfSession(app, candidate);
  if (!stage || !hasStages(app)) return null;
  return { n: app.stages.indexOf(stage) + 1, m: app.stages.length, title: stage.title };
}

async function loadPlan(db: Db, applicationId: string): Promise<PlanApp> {
  const [app] = await db.select({ mode: applications.mode, stages: applications.stages }).from(applications).where(eq(applications.id, applicationId));
  return app;
}

export async function loadSessionJob<J extends SessionJobShape>(db: Db, job: J, candidate: StageRow): Promise<J> {
  if (!candidate.applicationId) return job;
  return sessionJob(job, candidate, await loadPlan(db, candidate.applicationId));
}

export async function loadSessionGuide(db: Db, job: { guide: Guide }, candidate: StageRow): Promise<Guide> {
  if (!candidate.applicationId) return job.guide;
  return sessionGuide(job, candidate, await loadPlan(db, candidate.applicationId));
}

/** The job as the session sees it, its place in the application, and the plan, from one read of the application row. */
export async function loadSessionContext<J extends SessionJobShape>(db: Db, job: J, candidate: StageRow): Promise<{ job: J; stage: StageRef | null; app: PlanApp }> {
  if (!candidate.applicationId) return { job, stage: null, app: null };
  const app = await loadPlan(db, candidate.applicationId);
  return { job: sessionJob(job, candidate, app), stage: stageRefOf(app, candidate), app };
}
