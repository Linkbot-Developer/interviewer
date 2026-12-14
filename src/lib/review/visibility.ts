import type { Job, Candidate, Rating, ReviewMode } from "../db/schema";
import { allCompetencies } from "../guide/schema";
import type { Band, StoredEvidence, StoredReport } from "../report/schema";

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
 * Set to the deploy time of the build in which uiux f3 renders from getReviewView.
 * While null, no rating counts as blind: the agreement figures and snapshots are not built, and Assisted
 * mode cannot be switched on. Once set, only ratings created at or after it count. (Second review F1.)
 */
export const REVIEW_PAGES_LIVE_AT: Date | null = new Date("2026-12-14T09:07:29Z"); // set 2026-12-14: f3 renders from getReviewView, f2 compare passes the viewer

/** Flip only after the design-v7 §6.1 check has passed for every competency. (Critic M3.) */
export const ASSISTED_MODE_ALLOWED = false;

/**
 * The two switches above as the code reads them. Production code never assigns to this object; it is
 * here so a test can open and shut the gates without editing the constants.
 */
export const reviewGates: { liveAt: Date | null; assistedAllowed: boolean } = { liveAt: REVIEW_PAGES_LIVE_AT, assistedAllowed: ASSISTED_MODE_ALLOWED };

export const reviewPagesLiveAt = (): Date | null => reviewGates.liveAt;

/** Shown when an administrator tries to switch a job to Assisted before the gates are open. */
export const ASSISTED_UNAVAILABLE = "Assisted mode becomes available when the review pages record when AI numbers are shown.";

/**
 * Whether AI numbers may be shown. Only in an Assisted job, and only while Assisted mode is allowed at
 * all: a job already set to Assisted shows nothing until then. In Rate first nobody sees them, before or
 * after rating (owner decision D7): the AI's scores are kept as shadow data for the agreement report.
 */
export const aiVisible = (job: Pick<Job, "reviewMode">): boolean => job.reviewMode === "assisted" && reviewGates.assistedAllowed;

export type ReviewCompetency = {
  id: string;
  name: string;
  /** Present only when aiVisible. null: the AI found too little evidence to score. */
  aiScore?: number | null;
  rationale?: string;
  quotes: StoredEvidence[];
};

export type AssessmentView = {
  aiVisible: boolean;
  reviewMode: ReviewMode;
  hasReport: boolean;
  heuristic: boolean;
  /** Only when aiVisible: */
  band?: Band;
  weightedScore?: number | null;
  coverage?: number;
  summary?: string;
  strengths?: string[];
  gaps?: string[];
  competencies: ReviewCompetency[];
  /** Competencies this viewer has not rated yet. */
  unrated: string[];
};

/**
 * The report as this viewer may see it. Evidence quotes are always there; the AI's numbers, band,
 * rationale and narrative only when the job is Assisted. `ratings` only feeds `unrated`; other
 * people's rows are ignored.
 */
export function assessmentView(job: Pick<Job, "guide" | "reviewMode">, _candidate: Pick<Candidate, "id">, report: StoredReport | null, ratings: RatingRow[], viewer: RaterRef): AssessmentView {
  const visible = aiVisible(job);
  const mine = latestOwnRatings(ratings, viewer);
  const byId = new Map((report?.competencies ?? []).map((c) => [c.competencyId, c]));
  const competencies = allCompetencies(job.guide).map((g): ReviewCompetency => {
    const r = byId.get(g.id);
    const base: ReviewCompetency = { id: g.id, name: g.name, quotes: r?.evidence ?? [] };
    if (!visible || !r) return base;
    return { ...base, aiScore: r.score, rationale: r.rationale };
  });
  const view: AssessmentView = {
    aiVisible: visible,
    reviewMode: job.reviewMode,
    hasReport: report !== null,
    heuristic: report?.heuristic ?? false,
    competencies,
    unrated: requiredCompetencyIds(job, report).filter((id) => !mine.has(id)),
  };
  if (visible && report) {
    view.band = report.band;
    view.weightedScore = report.weightedScore;
    view.coverage = report.coverage;
    view.summary = report.summary;
    view.strengths = report.strengths;
    view.gaps = report.gaps;
  }
  return view;
}
