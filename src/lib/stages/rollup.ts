import { and, asc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, candidates, jobs, type Candidate } from "@/lib/db/schema";
import { allCompetencies, type Guide } from "@/lib/guide/schema";
import type { Viewer } from "@/lib/review/visibility";
import { getPipeline } from "./api";
import { hasStages, loadSessionGuide, stageOfSession, stageRefOf, type StageRef } from "./guide";
import { effectiveState } from "./state";
import type { PipelineRow } from "./types";

// One row per person (round 2). A person who is interviewed in three stages is three `candidates` rows and one application.
// Every list, count and queue the recruiter sees counts the application, never the session. A combined, single-stage or
// legacy session is its own application here (key = applicationId ?? id), so those lists count exactly as they did.

/** The key of a person: their application, or the session itself when it has none. */
export const personKey = (c: Pick<Candidate, "id" | "applicationId">) => c.applicationId ?? c.id;

/** What the candidate page needs about the session's own stage: its competencies, round titles and how many rounds were reached. */
export type StageReview = {
  guide: Guide;
  competencies: ReturnType<typeof allCompetencies>;
  roundTitles: [string, string][];
  roundCount: number;
  roundsCovered: number;
  stage: StageRef | null;
};

/**
 * The competencies, round titles and "rounds covered of N" of one session. For a plain session these are the job guide's and
 * every round the candidate spoke in, exactly as the page computed them before. For a stage session they are the stage's only.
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
 * Invited and completed per job, counting people. Invited = distinct applications. Completed = applications that are finished:
 * for a multi-stage application the live session of its last stage is completed; for any other, its session is completed.
 * A cancelled (replaced) session never decides it. Erased rows are left out, as before.
 */
export async function loadJobCounts(db: Db): Promise<Map<string, { invited: number; completed: number }>> {
  const rows = await db
    .select({ id: candidates.id, jobId: candidates.jobId, applicationId: candidates.applicationId, stageIndex: candidates.stageIndex, status: candidates.status, cancelledAt: candidates.cancelledAt })
    .from(candidates)
    .where(isNull(candidates.deletedAt));
  const plans = new Map((await db.select({ id: applications.id, mode: applications.mode, stages: applications.stages }).from(applications)).map((a) => [a.id, a]));
  const people = new Map<string, { jobId: string; rows: typeof rows }>();
  for (const r of rows) {
    const key = personKey(r);
    (people.get(key) ?? people.set(key, { jobId: r.jobId, rows: [] }).get(key)!).rows.push(r);
  }
  const out = new Map<string, { invited: number; completed: number }>();
  for (const [key, p] of people) {
    const app = plans.get(key);
    const live = p.rows.filter((r) => !r.cancelledAt);
    const done = hasStages(app) ? live.some((r) => r.stageIndex === app.stages.length - 1 && r.status === "completed") : p.rows.some((r) => r.status === "completed");
    const slot = out.get(p.jobId) ?? out.set(p.jobId, { invited: 0, completed: 0 }).get(p.jobId)!;
    slot.invited += 1;
    if (done) slot.completed += 1;
  }
  return out;
}

export type JobPeople = {
  /** Multi-stage applications, one row each, with the stage strip the job page draws. */
  staged: PipelineRow[];
  /** Sessions that are their own person: combined, single-stage and legacy. They render as before. */
  plain: string[];
};

/** The people of one job: a strip per multi-stage application, and the plain sessions. `staged.length + plain.length` is the head count. */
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

/** `Stage n: title` of a session, for a queue row. No total: a blind rater does not learn how many stages there are. */
export type StageLabel = { n: number; title: string };

/** The labels of the given sessions. A plain session has none. */
export async function loadStageLabels(db: Db, rows: Pick<Candidate, "id" | "applicationId" | "stageId" | "stageIndex">[]): Promise<Map<string, StageLabel>> {
  const ids = [...new Set(rows.map((r) => r.applicationId).filter((x): x is string => Boolean(x)))];
  const out = new Map<string, StageLabel>();
  if (ids.length === 0) return out;
  const plans = new Map((await db.select({ id: applications.id, mode: applications.mode, stages: applications.stages }).from(applications).where(inArray(applications.id, ids))).map((a) => [a.id, a]));
  for (const r of rows) {
    const app = r.applicationId ? plans.get(r.applicationId) : undefined;
    const stage = stageOfSession(app, r);
    if (stage && hasStages(app)) out.set(r.id, { n: app.stages.indexOf(stage) + 1, title: stage.title });
  }
  return out;
}

export type ImportWaitingItem = {
  candidateId: string;
  name: string;
  email: string;
  jobId: string;
  jobTitle: string;
  provider: Candidate["meetingProvider"];
  /** When the candidate agreed (ms). */
  consentAt: number;
  stage: StageLabel | null;
};

/**
 * Human-led sessions whose candidate agreed to transcript use and whose transcript is not imported yet, oldest first. Same rule
 * as the dashboard's list, plus the derived state: a session that is cancelled (replaced, or its application was rejected or
 * erased) is not waiting for anything, and a stage session carries its stage label.
 */
export async function loadImportWaiting(db: Db, now = new Date()): Promise<ImportWaitingItem[]> {
  const rows = await db
    .select({ c: candidates, jobTitle: jobs.title })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(and(eq(candidates.kind, "meeting"), ne(candidates.status, "completed"), isNotNull(candidates.consentAt), isNull(candidates.consentDeclinedAt), isNull(candidates.transcriptImportedAt), isNull(candidates.deletedAt)))
    .orderBy(asc(candidates.consentAt), asc(candidates.id));
  const appIds = [...new Set(rows.map((r) => r.c.applicationId).filter((x): x is string => Boolean(x)))];
  const apps = new Map((appIds.length ? await db.select().from(applications).where(inArray(applications.id, appIds)) : []).map((a) => [a.id, a]));
  const labels = await loadStageLabels(db, rows.map((r) => r.c));
  const out: ImportWaitingItem[] = [];
  for (const { c, jobTitle } of rows) {
    const app = c.applicationId ? apps.get(c.applicationId) : undefined;
    if (app && effectiveState(c, app, true, now) === "cancelled") continue;
    out.push({ candidateId: c.id, name: c.name, email: c.email, jobId: c.jobId, jobTitle, provider: c.meetingProvider, consentAt: (c.consentAt ?? new Date(0)).getTime(), stage: labels.get(c.id) ?? null });
  }
  return out;
}
