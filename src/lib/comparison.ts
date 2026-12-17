import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "./db";
import { candidates, ratings, reports, type Candidate, type Job } from "./db/schema";
import { allCompetencies } from "./guide/schema";
import type { StoredReport } from "./report/schema";
import { recordAiViews, stageBlindness, type StageBlindness } from "./review/ledger";
import { guideForStage } from "./stages/guide";
import { aiAccess, latestOwnRatings, ratingBy, sameRater, type Viewer } from "./review/visibility";

/**
 * The candidate columns a comparison needs. `reviewerScores` is not among them: it is one JSON shared
 * by every rater, and a second rater must never be handed another person's scores.
 */
export type ComparisonCandidate = Omit<Candidate, "reviewerScores">;

export type ComparisonRow = {
  candidate: ComparisonCandidate;
  /** The scorecard, or null when there is none or when this viewer may not see it yet (see aiAccess). */
  report: StoredReport | null;
  /** True when a scorecard exists, whether or not this viewer may see its numbers. */
  hasReport: boolean;
  /** True in Assisted; in Rate first only once this viewer has scored every competency of this interview. */
  aiVisible: boolean;
  /** Demo scoring, without a model. Shown even when the numbers are hidden. */
  heuristic: boolean;
  /** Model id that produced the scores, "heuristic" for demo scoring, or null when there is no report. */
  source: string | null;
  /** Per competency: the AI score (null while hidden) and this viewer's own rating, if any. */
  cells: { competencyId: string; ai: number | null; reviewer: number | null }[];
};

/**
 * Completed, non-deleted candidates for a job with their scores, in a stable order. AI numbers follow
 * the review rule (aiAccess): an Assisted job returns them, a Rate first job only for the interviews this
 * viewer has scored in full. The viewer sees only their own ratings.
 */
export async function comparison(db: Db, job: Job, viewer?: Viewer, opts: { stageIndex?: number } = {}): Promise<{ columns: ReturnType<typeof allCompetencies>; rows: ComparisonRow[] }> {
  // A job with stages compares one stage at a time (default: the first): that stage's competencies as columns, and only that
  // stage's sessions as rows, so a screening cell is never set beside another person's final-stage cell. A combined job is unchanged.
  const stages = job.stageMode !== "combined" && job.stages && job.stages.length > 1 ? job.stages : null;
  const stageIndex = stages ? Math.min(Math.max(Math.trunc(opts.stageIndex ?? 0) || 0, 0), stages.length - 1) : null;
  const guide = stages && stageIndex !== null ? guideForStage(job.guide, stages[stageIndex]!) : job.guide;
  const columns = allCompetencies(guide);
  const found = await db
    .select()
    .from(candidates)
    .where(and(eq(candidates.jobId, job.id), eq(candidates.status, "completed"), isNull(candidates.deletedAt), ...(stageIndex !== null ? [eq(candidates.stageIndex, stageIndex)] : [])));
  // Stage blindness (design-v2 D8), applied here so every caller (compare page, CSV, job page) is covered. Per application: a
  // session this viewer may not open yet is dropped, and so is every stage after one they are blind on; a blind session loses
  // its decision, note and AI cells; and the application id is withheld while they are blind anywhere in it. A caller with no
  // viewer cannot have rated anything, so only the blind-stage rules apply to it (it is shown no more than a blind rater is).
  const blindOf = new Map<string, StageBlindness>();
  if (stages) {
    for (const applicationId of new Set(found.map((p) => p.applicationId).filter((x): x is string => Boolean(x)))) {
      blindOf.set(applicationId, await stageBlindness(db, applicationId, viewer ?? { email: "", userId: null }));
    }
  }
  const people = found.filter((p) => {
    const b = p.applicationId ? blindOf.get(p.applicationId) : undefined;
    if (!b) return true;
    if (viewer && b.hiddenSessionIds.has(p.id)) return false;
    return b.hideAfterStageIndex === null || p.stageIndex <= b.hideAfterStageIndex;
  });
  const reportRows = people.length ? await db.select().from(reports).where(inArray(reports.candidateId, people.map((p) => p.id))) : [];
  const byId = new Map(reportRows.map((r) => [r.candidateId, r.report]));
  const sourceById = new Map(reportRows.map((r) => [r.candidateId, r.source]));
  const ledger = people.length ? await db.select().from(ratings).where(inArray(ratings.candidateId, people.map((p) => p.id))) : [];
  const shown: string[] = [];
  const rows = people
    .map((candidate) => {
      const report = byId.get(candidate.id) ?? null;
      const rows = ledger.filter((r) => r.candidateId === candidate.id);
      const own = viewer ? rows.filter((r) => sameRater(ratingBy(r), viewer)) : [];
      const stageBlind = candidate.applicationId ? blindOf.get(candidate.applicationId) : undefined;
      const blindStage = Boolean(stageBlind?.blindSessionIds.has(candidate.id));
      // The review page's rule for this viewer and interview; AI numbers of a blind stage are not shown here either way.
      const visible = aiAccess({ guide, reviewMode: job.reviewMode }, candidate, report, rows, viewer ?? null).visible && !blindStage;
      if (visible && report && viewer) shown.push(candidate.id);
      const mine = latestOwnRatings(own, viewer ?? { email: "" });
      // Ratings from before the ledger existed live only in the JSON; show them while no ledger row exists.
      const legacy = viewer && rows.length === 0 ? candidate.reviewerScores : null;
      const { reviewerScores: _shared, ...narrowed } = candidate;
      // A blind second rater (or a caller with no viewer) does not get the decision or note of an interview that
      // is waiting for a second rating. (Round-7 re-check M1.)
      const blind = blindStage || (candidate.secondRating === "requested" && !(viewer && rows.some((r) => r.role === "first" && sameRater(ratingBy(r), viewer))));
      const hideApp = Boolean(stageBlind?.hideApplicationOutcome);
      const shownCandidate = hideApp ? { ...narrowed, applicationId: null } : narrowed;
      return {
        candidate: blind ? { ...shownCandidate, decision: null, decisionBy: null, decisionAt: null, note: null } : shownCandidate,
        report: visible ? report : null,
        hasReport: report !== null,
        aiVisible: visible,
        heuristic: report?.heuristic ?? false,
        source: sourceById.get(candidate.id) ?? null,
        cells: columns.map((c) => ({
          competencyId: c.id,
          ai: visible ? (report?.competencies.find((x) => x.competencyId === c.id)?.score ?? null) : null,
          reviewer: viewer && !blindStage ? (mine.has(c.id) ? mine.get(c.id)!.score : (legacy?.[c.id] ?? null)) : null,
        })),
      };
    })
    // Alphabetical, so the table does not present itself as a ranking.
    .sort((a, b) => a.candidate.name.localeCompare(b.candidate.name));
  // Numbers returned to a rater: note the first time, so later ratings can be told apart.
  if (viewer && shown.length > 0) await recordAiViews(db, shown, viewer);
  return { columns, rows };
}
