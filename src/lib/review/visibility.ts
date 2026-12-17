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
  const own = rows.filter((r) => sameRater(ratingBy(r), viewer));
  for (const r of own.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))) mine.set(r.competencyId, r);
  return mine;
}

/** Only ratings created at or after this time count in the agreement figures and snapshots; while null, none do. */
export const REVIEW_PAGES_LIVE_AT: Date | null = new Date("2026-12-14T09:07:29Z");

export const reviewGates: { liveAt: Date | null } = { liveAt: REVIEW_PAGES_LIVE_AT };

export const reviewPagesLiveAt = (): Date | null => reviewGates.liveAt;

/**
 * What one viewer may see of the AI's assessment of one interview, and the competencies they still have to score.
 * Assisted shows it from the start. Rate first shows it once the viewer has scored every competency.
 * Whoever may still give the blind second rating sees it in neither mode until that rating is done.
 * A cleared score counts as not scored. With no viewer, Rate first shows nothing.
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

type ReviewCompetency = {
  id: string;
  name: string;
  /** Present only when aiVisible and the report covers this competency. A null score means too little evidence to score. */
  ai?: { score: number | null; rationale: string };
  quotes: StoredEvidence[];
};

/** The AI's overall view of one interview: its fit (the band), the weighted score behind it, and the narrative. */
export type AiOverall = Pick<StoredReport, "band" | "weightedScore" | "coverage" | "summary" | "strengths" | "gaps">;

export type AssessmentView = {
  aiVisible: boolean;
  reviewMode: ReviewMode;
  hasReport: boolean;
  heuristic: boolean;
  /** Present exactly when aiVisible and there is a report. */
  overall?: AiOverall;
  competencies: ReviewCompetency[];
  /** Competencies this viewer has not scored yet. */
  unrated: string[];
};

/**
 * The report as this viewer may see it. Evidence quotes are always there. The AI's fit, scores, rationales and
 * narrative are there only when aiAccess allows them. Other people's scores never enter the view.
 */
export function assessmentView(job: Pick<Job, "guide" | "reviewMode">, candidate: Pick<Candidate, "secondRating">, report: StoredReport | null, ratings: RatingRow[], viewer: RaterRef): AssessmentView {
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
