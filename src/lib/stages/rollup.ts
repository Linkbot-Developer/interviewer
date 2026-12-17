import { and, asc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, candidates, jobs, type Candidate } from "@/lib/db/schema";
import { allCompetencies, type Guide } from "@/lib/guide/schema";
import type { Viewer } from "@/lib/review/visibility";
import { getPipeline } from "./api";
import { hasStages, loadSessionGuide, stageOfSession, stageRefOf, type StageRef } from "./guide";
import { effectiveState } from "./state";
import type { PipelineRow } from "./types";

// Per-person rollups for the recruiter's lists, counts and queues. A person is an application, or a session that has none.

type Application = typeof applications.$inferSelect;
type PlanApp = Pick<Application, "id" | "mode" | "stages">;

type StageReview = {
  guide: Guide;
  competencies: ReturnType<typeof allCompetencies>;
  roundTitles: [string, string][];
  roundCount: number;
  roundsCovered: number;
  stage: StageRef | null;
};

const applicationIdsOf = (rows: Pick<Candidate, "applicationId">[]) => [...new Set(rows.map((r) => r.applicationId).filter((x): x is string => Boolean(x)))];

/**
 * The guide, competencies, round titles and "rounds covered of N" of one session. A stage session counts only its own
 * stage's rounds; a plain session counts every round the candidate spoke in.
 */
export async function loadStageReview(db: Db, job: { guide: Guide }, candidate: Pick<Candidate, "stageId" | "stageIndex" | "applicationId">, history: { role: string; roundId: string }[]): Promise<StageReview> {
  const guide = await loadSessionGuide(db, job, candidate);
  const staged = guide !== job.guide;
  const own = new Set(guide.rounds.map((r) => r.id));
  const spoke = new Set(history.filter((t) => t.role === "candidate" && (!staged || own.has(t.roundId))).map((t) => t.roundId));
  let stage: StageRef | null = null;
  if (candidate.applicationId) {
    const [app] = await db.select({ mode: applications.mode, stages: applications.stages }).from(applications).where(eq(applications.id, candidate.applicationId));
    stage = stageRefOf(app, candidate);
  }
  return { guide, competencies: allCompetencies(guide), roundTitles: guide.rounds.map((r) => [r.id, r.title]), roundCount: guide.rounds.length, roundsCovered: spoke.size, stage };
}

/**
 * Invited and completed people per job. A multi-stage application is completed when the live session of its last stage is;
 * any other person when their session is. Erased sessions are left out.
 */
export async function loadJobCounts(db: Db): Promise<Map<string, { invited: number; completed: number }>> {
  const rows = await db
    .select({ id: candidates.id, jobId: candidates.jobId, applicationId: candidates.applicationId, stageIndex: candidates.stageIndex, status: candidates.status, cancelledAt: candidates.cancelledAt })
    .from(candidates)
    .where(isNull(candidates.deletedAt));
  const plans = new Map((await db.select({ id: applications.id, mode: applications.mode, stages: applications.stages }).from(applications)).map((a) => [a.id, a]));
  const people = new Map<string, { jobId: string; rows: typeof rows }>();
  for (const r of rows) {
    const key = r.applicationId ?? r.id;
    (people.get(key) ?? people.set(key, { jobId: r.jobId, rows: [] }).get(key)!).rows.push(r);
  }
  const out = new Map<string, { invited: number; completed: number }>();
  for (const [key, p] of people) {
    const app = plans.get(key);
    const done = hasStages(app) ? p.rows.some((r) => !r.cancelledAt && r.stageIndex === app.stages.length - 1 && r.status === "completed") : p.rows.some((r) => r.status === "completed");
    const slot = out.get(p.jobId) ?? out.set(p.jobId, { invited: 0, completed: 0 }).get(p.jobId)!;
    slot.invited += 1;
    if (done) slot.completed += 1;
  }
  return out;
}

type JobPeople = {
  /** Multi-stage applications, one row each, with the stage strip the job page draws. */
  staged: PipelineRow[];
  /** Ids of sessions that are their own person: combined, single-stage and legacy. */
  plain: string[];
};

/** The people of one job: a strip per multi-stage application, and the plain sessions. */
export async function loadJobPeople(db: Db, jobId: string, viewer: Viewer): Promise<JobPeople> {
  const pipeline = await getPipeline(db, jobId, viewer);
  const apps = await db.select({ id: applications.id, mode: applications.mode, stages: applications.stages }).from(applications).where(eq(applications.jobId, jobId));
  const planOf = new Map(apps.map((a) => [a.id, a]));
  const staged = pipeline.filter((p) => hasStages(planOf.get(p.applicationId)));
  const stagedIds = new Set(staged.map((s) => s.applicationId));
  const sessions = await db
    .select({ id: candidates.id, applicationId: candidates.applicationId })
    .from(candidates)
    .where(and(eq(candidates.jobId, jobId), isNull(candidates.deletedAt), isNull(candidates.cancelledAt)))
    .orderBy(asc(candidates.createdAt), asc(candidates.id));
  const plain = sessions.filter((s) => !s.applicationId || !stagedIds.has(s.applicationId)).map((s) => s.id);
  return { staged, plain };
}

/** `Stage n: title` of a session, with no stage total. */
export type StageLabel = { n: number; title: string };

type LabelRow = Pick<Candidate, "id" | "applicationId" | "stageId" | "stageIndex">;

function stageLabelsOf(rows: LabelRow[], plans: Map<string, PlanApp>): Map<string, StageLabel> {
  const out = new Map<string, StageLabel>();
  for (const r of rows) {
    const app = r.applicationId ? plans.get(r.applicationId) : undefined;
    const stage = stageOfSession(app, r);
    if (stage && hasStages(app)) out.set(r.id, { n: app.stages.indexOf(stage) + 1, title: stage.title });
  }
  return out;
}

/** The stage labels of the given sessions. A plain session has none. */
export async function loadStageLabels(db: Db, rows: LabelRow[]): Promise<Map<string, StageLabel>> {
  const ids = applicationIdsOf(rows);
  if (ids.length === 0) return new Map();
  const plans = await db.select({ id: applications.id, mode: applications.mode, stages: applications.stages }).from(applications).where(inArray(applications.id, ids));
  return stageLabelsOf(rows, new Map(plans.map((a) => [a.id, a])));
}

type ImportWaitingItem = {
  candidateId: string;
  name: string;
  email: string;
  jobId: string;
  jobTitle: string;
  provider: Candidate["meetingProvider"];
  /** When the candidate agreed, in ms. */
  consentAt: number;
  stage: StageLabel | null;
};

/**
 * Meeting sessions whose candidate agreed to transcript use and whose transcript is not imported yet, oldest consent first.
 * Cancelled sessions are left out.
 */
export async function loadImportWaiting(db: Db, now = new Date()): Promise<ImportWaitingItem[]> {
  const rows = await db
    .select({ c: candidates, jobTitle: jobs.title })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(and(eq(candidates.kind, "meeting"), ne(candidates.status, "completed"), isNotNull(candidates.consentAt), isNull(candidates.consentDeclinedAt), isNull(candidates.transcriptImportedAt), isNull(candidates.deletedAt)))
    .orderBy(asc(candidates.consentAt), asc(candidates.id));
  const appIds = applicationIdsOf(rows.map((r) => r.c));
  const apps = new Map((appIds.length ? await db.select().from(applications).where(inArray(applications.id, appIds)) : []).map((a) => [a.id, a]));
  const labels = stageLabelsOf(rows.map((r) => r.c), apps);
  const out: ImportWaitingItem[] = [];
  for (const { c, jobTitle } of rows) {
    const app = c.applicationId ? apps.get(c.applicationId) : undefined;
    if (app && effectiveState(c, app, true, now) === "cancelled") continue;
    out.push({ candidateId: c.id, name: c.name, email: c.email, jobId: c.jobId, jobTitle, provider: c.meetingProvider, consentAt: (c.consentAt ?? new Date(0)).getTime(), stage: labels.get(c.id) ?? null });
  }
  return out;
}
