import { and, eq, inArray, isNull } from "drizzle-orm";
import { clamp } from "./clamp";
import type { Db } from "./db";
import { candidates, ratings, reports, type Candidate, type Job } from "./db/schema";
import { allCompetencies } from "./guide/schema";
import type { StoredReport } from "./report/schema";
import { recordAiViews, stageBlindness, type StageBlindness } from "./review/ledger";
import { guideForStage } from "./stages/guide";
import { aiAccess, latestOwnRatings, ratingBy, sameRater, type Viewer } from "./review/visibility";

type ComparisonCandidate = Omit<Candidate, "reviewerScores">;

type ComparisonRow = {
  candidate: ComparisonCandidate;
  report: StoredReport | null;
  hasReport: boolean;
  aiVisible: boolean;
  heuristic: boolean;
  source: string | null;
  cells: { competencyId: string; ai: number | null; reviewer: number | null }[];
};

function stageScope(job: Job, requested: number | undefined) {
  const stages = job.stageMode !== "combined" && job.stages && job.stages.length > 1 ? job.stages : null;
  if (!stages) return { stageIndex: null, guide: job.guide };
  const stageIndex = clamp(Math.trunc(requested ?? 0) || 0, 0, stages.length - 1);
  return { stageIndex, guide: guideForStage(job.guide, stages[stageIndex]!) };
}

async function blindnessByApplication(db: Db, sessions: Candidate[], viewer: Viewer | undefined): Promise<Map<string, StageBlindness>> {
  const blindOf = new Map<string, StageBlindness>();
  const applicationIds = new Set(sessions.flatMap((s) => (s.applicationId ? [s.applicationId] : [])));
  for (const applicationId of applicationIds) {
    blindOf.set(applicationId, await stageBlindness(db, applicationId, viewer ?? { email: "", userId: null }));
  }
  return blindOf;
}

function redactedCandidate(candidate: Candidate, hideDecision: boolean, hideApplication: boolean): ComparisonCandidate {
  const { reviewerScores: _shared, ...narrowed } = candidate;
  const shown = hideApplication ? { ...narrowed, applicationId: null } : narrowed;
  return hideDecision ? { ...shown, decision: null, decisionBy: null, decisionAt: null, note: null } : shown;
}

/**
 * Completed, non-deleted candidates of a job (one stage at a time for a staged job) with their scores, sorted
 * by name. AI numbers and ratings follow the review rule (aiAccess) and stage blindness for this viewer.
 */
export async function comparison(db: Db, job: Job, viewer?: Viewer, opts: { stageIndex?: number } = {}): Promise<{ columns: ReturnType<typeof allCompetencies>; rows: ComparisonRow[] }> {
  const { stageIndex, guide } = stageScope(job, opts.stageIndex);
  const columns = allCompetencies(guide);
  const found = await db
    .select()
    .from(candidates)
    .where(and(eq(candidates.jobId, job.id), eq(candidates.status, "completed"), isNull(candidates.deletedAt), ...(stageIndex !== null ? [eq(candidates.stageIndex, stageIndex)] : [])));
  const blindOf = stageIndex !== null ? await blindnessByApplication(db, found, viewer) : new Map<string, StageBlindness>();
  const people = found.filter((p) => {
    const b = p.applicationId ? blindOf.get(p.applicationId) : undefined;
    if (!b) return true;
    if (viewer && b.hiddenSessionIds.has(p.id)) return false;
    return b.hideAfterStageIndex === null || p.stageIndex <= b.hideAfterStageIndex;
  });
  const ids = people.map((p) => p.id);
  const reportRows = ids.length ? await db.select().from(reports).where(inArray(reports.candidateId, ids)) : [];
  const reportOf = new Map(reportRows.map((r) => [r.candidateId, r]));
  const ledger = ids.length ? await db.select().from(ratings).where(inArray(ratings.candidateId, ids)) : [];
  const ratingsOf = Map.groupBy(ledger, (r) => r.candidateId);
  const shown: string[] = [];
  const rows = people
    .map((candidate): ComparisonRow => {
      const stored = reportOf.get(candidate.id);
      const report = stored?.report ?? null;
      const candidateRatings = ratingsOf.get(candidate.id) ?? [];
      const stageBlind = candidate.applicationId ? blindOf.get(candidate.applicationId) : undefined;
      const blindStage = Boolean(stageBlind?.blindSessionIds.has(candidate.id));
      const visible = aiAccess({ guide, reviewMode: job.reviewMode }, candidate, report, candidateRatings, viewer ?? null).visible && !blindStage;
      if (visible && report && viewer) shown.push(candidate.id);
      const mine = viewer ? latestOwnRatings(candidateRatings, viewer) : new Map<string, (typeof ledger)[number]>();
      const legacy = viewer && candidateRatings.length === 0 ? candidate.reviewerScores : null;
      const blindSecondRater = candidate.secondRating === "requested" && !(viewer && candidateRatings.some((r) => r.role === "first" && sameRater(ratingBy(r), viewer)));
      return {
        candidate: redactedCandidate(candidate, blindStage || blindSecondRater, Boolean(stageBlind?.hideApplicationOutcome)),
        report: visible ? report : null,
        hasReport: report !== null,
        aiVisible: visible,
        heuristic: report?.heuristic ?? false,
        source: stored?.source ?? null,
        cells: columns.map((c) => ({
          competencyId: c.id,
          ai: visible ? (report?.competencies.find((x) => x.competencyId === c.id)?.score ?? null) : null,
          reviewer: viewer && !blindStage ? (mine.has(c.id) ? mine.get(c.id)!.score : (legacy?.[c.id] ?? null)) : null,
        })),
      };
    })
    .sort((a, b) => a.candidate.name.localeCompare(b.candidate.name));
  if (viewer && shown.length > 0) await recordAiViews(db, shown, viewer);
  return { columns, rows };
}
