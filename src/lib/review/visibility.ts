import type { Job, Candidate, Rating, ReviewMode } from "../db/schema";
import { allCompetencies } from "../guide/schema";
import type { StoredEvidence, StoredReport } from "../report/schema";

/** A signed-in person as the review code sees them. `userId` is null for the bootstrap administrator. */
export type Viewer = { email: string; userId?: string | null };

type RaterRef = { email: string; userId?: string | null };

/** Two accounts are one person when the user ids match, or, if either has none, the emails do. */
export function sameRater(a: RaterRef, b: RaterRef): boolean {
  if (a.userId && b.userId) return a.userId === b.userId;
  return a.email.trim().toLowerCase() === b.email.trim().toLowerCase();
}

/** Key for "this viewer first saw AI numbers": the user id, or the email for the bootstrap administrator. */
export const viewerKey = (v: RaterRef) => (v.userId ? v.userId : `email:${v.email.trim().toLowerCase()}`);

type RatingRow = Pick<Rating, "competencyId" | "score" | "raterEmail" | "raterUserId" | "role" | "createdAt" | "id">;

export const ratingBy = (row: Pick<Rating, "raterEmail" | "raterUserId">): RaterRef => ({ email: row.raterEmail, userId: row.raterUserId });

/** The competencies a reviewer rates, and so the ones that must all be rated before AI numbers appear. */
export function requiredCompetencyIds(job: Pick<Job, "guide">, report: StoredReport | null): string[] {
  const guideIds = allCompetencies(job.guide).map((c) => c.id);
  if (!report) return guideIds;
  const inReport = new Set(report.competencies.map((c) => c.competencyId));
  const both = guideIds.filter((id) => inReport.has(id));
  return both.length > 0 ? both : guideIds;
}

/** This viewer's latest row per competency, whichever role they rated in. */
export function latestOwnRatings<T extends RatingRow>(rows: T[], viewer: RaterRef): Map<string, T> {
  const mine = new Map<string, T>();
  for (const r of [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))) {
    if (sameRater(ratingBy(r), viewer)) mine.set(r.competencyId, r);
  }
  return mine;
}

/**
 * The deploy time of the build in which uiux f3 renders from getReviewView. Only ratings created at or after it
 * count in the agreement figures and snapshots; while null, none do. (Second review F1.)
 */
export const REVIEW_PAGES_LIVE_AT: Date | null = new Date("2026-12-14T09:07:29Z"); // set 2026-12-14: f3 renders from getReviewView, f2 compare passes the viewer

/** REVIEW_PAGES_LIVE_AT as the code reads it. Production code never assigns to this object; a test moves it instead of editing the constant. */
export const reviewGates: { liveAt: Date | null } = { liveAt: REVIEW_PAGES_LIVE_AT };

export const reviewPagesLiveAt = (): Date | null => reviewGates.liveAt;

/**
 * What one viewer may see of the AI's assessment of one interview (its fit, summary, scores and rationales), and the
 * competencies they still have to score.
 * - Assisted: the assessment shows from the start.
 * - Rate first: it shows once the viewer has scored every competency, so the AI's numbers cannot anchor theirs. This
 *   replaces owner decision D7, under which Rate first never showed them.
 * - Whoever may still give the blind second rating of this interview sees it in neither mode until that rating is done.
 * A cleared score counts as not scored: the page shows it as "Not set". With no viewer, Rate first shows nothing.
 */
export function aiAccess(
  job: Pick<Job, "guide" | "reviewMode">,
  candidate: Pick<Candidate, "secondRating">,
  report: StoredReport | null,
  ratings: RatingRow[],
  viewer: RaterRef | null,
): { visible: boolean; unrated: string[] } {
  const mine = viewer ? latestOwnRatings(ratings, viewer) : new Map<string, RatingRow>();
  const unrated = requiredCompetencyIds(job, report).filter((id) => (mine.get(id)?.score ?? null) === null);
  const ratedFirst = viewer !== null && ratings.some((r) => r.role === "first" && sameRater(ratingBy(r), viewer));
  const blindSecondRater = candidate.secondRating === "requested" && !ratedFirst;
  return { visible: !blindSecondRater && (job.reviewMode === "assisted" || unrated.length === 0), unrated };
}

export type ReviewCompetency = {
  id: string;
  name: string;
  /** The AI's score and rationale: only when aiVisible and the report covers this competency. score null: too little evidence to score. */
  ai?: { score: number | null; rationale: string };
  quotes: StoredEvidence[];
};

/** The AI's overall view of one interview: its fit (the band), the weighted score behind it, and the narrative. */
export type AiOverall = Pick<StoredReport, "band" | "weightedScore" | "coverage" | "summary" | "strengths" | "gaps">;

export type AssessmentView = {
  /** Whether this viewer may see the AI's assessment (aiAccess). */
  aiVisible: boolean;
  reviewMode: ReviewMode;
  hasReport: boolean;
  heuristic: boolean;
  /** Present exactly when aiVisible and there is a report. */
  overall?: AiOverall;
  competencies: ReviewCompetency[];
  /** Competencies this viewer has not scored yet. In Rate first the AI's assessment shows once this is empty. */
  unrated: string[];
};

/**
 * The report as this viewer may see it. Evidence quotes are always there; the AI's fit, scores,
 * rationales and narrative only when aiAccess allows them. `ratings` only decides `unrated` and
 * whether this viewer rated first; other people's scores are never copied into the view.
 */
export function assessmentView(job: Pick<Job, "guide" | "reviewMode">, candidate: Pick<Candidate, "id" | "secondRating">, report: StoredReport | null, ratings: RatingRow[], viewer: RaterRef): AssessmentView {
  const { visible, unrated } = aiAccess(job, candidate, report, ratings, viewer);
  const byId = new Map((report?.competencies ?? []).map((c) => [c.competencyId, c]));
  const competencies = allCompetencies(job.guide).map((g): ReviewCompetency => {
    const r = byId.get(g.id);
    const base: ReviewCompetency = { id: g.id, name: g.name, quotes: r?.evidence ?? [] };
    return visible && r ? { ...base, ai: { score: r.score, rationale: r.rationale } } : base;
  });
  return {
    aiVisible: visible,
    reviewMode: job.reviewMode,
    hasReport: report !== null,
    heuristic: report?.heuristic ?? false,
    ...(visible && report
      ? { overall: { band: report.band, weightedScore: report.weightedScore, coverage: report.coverage, summary: report.summary, strengths: report.strengths, gaps: report.gaps } }
      : {}),
    competencies,
    unrated,
  };
}
