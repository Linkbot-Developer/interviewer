import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { aiViews, applications, candidates, ratings, type Candidate, type Rating } from "../db/schema";
import { newId } from "../ids";
import { hasStages, loadSessionGuide } from "../stages/guide";
import { SECOND_RATING_SHARE, secondRatingDraw } from "./second-rating";
import { ratingBy, requiredCompetencyIds, sameRater, viewerKey, latestOwnRatings, type Viewer } from "./visibility";
import type { Job } from "../db/schema";
import type { StoredReport } from "../report/schema";

/** Every rating row for a candidate, oldest first. Callers must only hand a viewer their own rows. */
export const loadRatings = (db: Db, candidateId: string) =>
  db.select().from(ratings).where(eq(ratings.candidateId, candidateId)).orderBy(asc(ratings.createdAt), asc(ratings.id));

/**
 * True while this interview waits for a blind second rating and this person did not rate it first: they must not
 * learn the decision, the note, other raters' scores or who did what, from any page or download. (Round-7 re-check M1.)
 */
export async function isBlindSecondRater(db: Db, candidate: Pick<Candidate, "id" | "secondRating">, viewer: Viewer): Promise<boolean> {
  if (candidate.secondRating !== "requested") return false;
  return !(await hasRatedAs(db, candidate.id, viewer, "first"));
}

/** True when this person has saved a rating for the candidate in the given role. */
export async function hasRatedAs(db: Db, candidateId: string, viewer: Viewer, role: Rating["role"]): Promise<boolean> {
  return (await loadRatings(db, candidateId)).some((r) => r.role === role && sameRater(ratingBy(r), viewer));
}

/**
 * Notes that this viewer has been shown AI numbers for these candidates. Only the first time is kept,
 * and nothing is written for a candidate who has been erased: the insert selects from the candidate row
 * with `deleted_at IS NULL`, so an erasure that lands between a caller's check and this write wins.
 */
export async function recordAiViews(db: Db, candidateIds: string[], viewer: Viewer, now = new Date()): Promise<void> {
  if (candidateIds.length === 0) return;
  const ids = sql.join(candidateIds.map((id) => sql`${id}`), sql`, `);
  await db.run(
    sql`INSERT OR IGNORE INTO ai_views (id, candidate_id, viewer_key, first_at)
        SELECT lower(hex(randomblob(16))), c.id, ${viewerKey(viewer)}, ${now.getTime()} FROM candidates c WHERE c.id IN (${ids}) AND c.deleted_at IS NULL`,
  );
}

export const recordAiView = (db: Db, candidateId: string, viewer: Viewer, now = new Date()) => recordAiViews(db, [candidateId], viewer, now);

/** Shown to a person who may not rate a drawn interview as a first rater. */
export const DRAWN_FOR_SECOND_RATING = "This interview is drawn for a blind second rating. Rate it from the second-rating queue.";
export const SECOND_RATER_CANNOT_RATE_FIRST = "You gave the second rating on this interview, so you cannot also rate it first.";

/** Why this person may not save a first-role rating on this interview right now, or null if they may. */
export async function firstRatingRefusal(db: Db, candidate: Pick<Candidate, "id" | "secondRating">, rater: Viewer): Promise<string | null> {
  const rows = await loadRatings(db, candidate.id);
  if (rows.some((r) => r.role === "second" && sameRater(ratingBy(r), rater))) return SECOND_RATER_CANNOT_RATE_FIRST;
  if (candidate.secondRating === "requested" && !rows.some((r) => r.role === "first" && sameRater(ratingBy(r), rater))) return DRAWN_FOR_SECOND_RATING;
  return null;
}

async function firstAiView(db: Db, candidateId: string, viewer: Viewer): Promise<Date | null> {
  const [row] = await db.select().from(aiViews).where(and(eq(aiViews.candidateId, candidateId), eq(aiViews.viewerKey, viewerKey(viewer))));
  return row?.firstAt ?? null;
}

export type SaveRating = {
  candidate: Pick<Candidate, "id" | "jobId" | "secondRatingDraw" | "secondRating">;
  competencyId: string;
  /** 1-5, or null for "no evidence". */
  score: number | null;
  rater: Viewer;
  role: Rating["role"];
  /**
   * The JSON copy of the first rater's scores that older pages read. Written in the same batch only while
   * there is a single first rater and the interview is not drawn for a blind second rating; never
   * merged across people.
   */
  legacyScores?: Record<string, number>;
  now?: Date;
};

/**
 * Appends one rating. In the same atomic batch the first rating on an interview makes the second-rating
 * draw (once), and a lone first rater's JSON copy is refreshed unless the interview was drawn. Never
 * updates an existing rating row. Every write is conditional on the candidate not being erased, so a
 * delete that lands after the caller's check leaves no rows behind.
 */
export async function saveRating(db: Db, input: SaveRating): Promise<Rating> {
  const now = input.now ?? new Date();
  const row: Rating = {
    id: newId(),
    candidateId: input.candidate.id,
    jobId: input.candidate.jobId,
    competencyId: input.competencyId,
    score: input.score,
    raterEmail: input.rater.email.trim().toLowerCase(),
    raterUserId: input.rater.userId ?? null,
    role: input.role,
    sawAiAt: await firstAiView(db, input.candidate.id, input.rater),
    createdAt: now,
  };
  const live = and(eq(candidates.id, input.candidate.id), isNull(candidates.deletedAt));
  const insert: BatchItem<"sqlite"> = db.run(
    sql`INSERT INTO ratings (id, candidate_id, job_id, competency_id, score, rater_email, rater_user_id, role, saw_ai_at, created_at)
        SELECT ${row.id}, c.id, ${row.jobId}, ${row.competencyId}, ${row.score}, ${row.raterEmail}, ${row.raterUserId}, ${row.role}, ${row.sawAiAt?.getTime() ?? null}, ${row.createdAt.getTime()}
        FROM candidates c WHERE c.id = ${row.candidateId} AND c.deleted_at IS NULL`,
  );
  const statements: BatchItem<"sqlite">[] = [];
  // The draw comes first: whether the interview is drawn decides whether the JSON mirror may be written at all.
  const drawn =
    input.candidate.secondRatingDraw === null ? secondRatingDraw(input.candidate.id) < SECOND_RATING_SHARE : input.candidate.secondRating !== null;
  if (input.role === "first" && input.candidate.secondRatingDraw === null) {
    const u = secondRatingDraw(input.candidate.id);
    statements.push(
      db
        .update(candidates)
        .set({ secondRatingDraw: u, secondRating: u < SECOND_RATING_SHARE ? "requested" : null })
        .where(and(live, isNull(candidates.secondRatingDraw))),
    );
  }
  if (input.role === "first" && input.legacyScores && !drawn) {
    const others = (await loadRatings(db, input.candidate.id)).some((r) => r.role === "first" && !sameRater(ratingBy(r), input.rater));
    if (!others) statements.push(db.update(candidates).set({ reviewerScores: input.legacyScores }).where(live));
  }
  await db.batch([insert, ...statements]);
  return row;
}

/**
 * What a viewer may see across the stages of one application (design-v2 D8, a1 section 3). b3's getPipeline and
 * getApplicationView apply it; nothing here is a UI rule.
 * - A rater of a stage sees nothing from other stages before rating it, the recruiter who decided included: a stage the viewer
 *   has already rated is hidden while another completed stage still waits for their rating.
 * - A blind second rater of a stage sees nothing from any other stage until the second rating is done, and does not learn that
 *   later stages exist, nor the application's status, link state or waitingOn (`hideApplicationOutcome`).
 */
export type StageBlindness = {
  /** Sessions whose content (decision, ratings, notes, report, transcript, existence of a link) this viewer may not open now. */
  hiddenSessionIds: Set<string>;
  /** Sessions where the viewer is a blind second rater (or could still be): decision-derived state is shown as `completed`. */
  blindSessionIds: Set<string>;
  /** The lowest stage index on which the viewer is blind: that stage and every later one are invisible to them. Null: none. */
  hideAfterStageIndex: number | null;
  /** True while the viewer is blind anywhere: withhold application status, link state, waitingOn and next actions. */
  hideApplicationOutcome: boolean;
};

export async function stageBlindness(db: Db, applicationId: string, viewer: Viewer): Promise<StageBlindness> {
  const sessions = await db
    .select({ id: candidates.id, stageIndex: candidates.stageIndex, status: candidates.status, secondRating: candidates.secondRating })
    .from(candidates)
    .where(and(eq(candidates.applicationId, applicationId), isNull(candidates.cancelledAt), isNull(candidates.deletedAt)))
    .orderBy(asc(candidates.stageIndex));
  const anchors = new Set<string>(); // completed sessions that still wait for this viewer's rating, and blind ones
  const blind = new Set<string>();
  for (const s of sessions) {
    if (s.status !== "completed") continue;
    const rows = await loadRatings(db, s.id);
    if (s.secondRating === "requested" && !rows.some((r) => r.role === "first" && sameRater(ratingBy(r), viewer))) {
      blind.add(s.id);
      anchors.add(s.id);
    }
    if (!rows.some((r) => sameRater(ratingBy(r), viewer))) anchors.add(s.id);
  }
  const hidden = new Set<string>();
  for (const t of sessions) {
    for (const a of anchors) if (a !== t.id && (blind.has(a) || !anchors.has(t.id))) hidden.add(t.id);
  }
  const blindIndexes = sessions.filter((s) => blind.has(s.id)).map((s) => s.stageIndex);
  return { hiddenSessionIds: hidden, blindSessionIds: blind, hideAfterStageIndex: blindIndexes.length ? Math.min(...blindIndexes) : null, hideApplicationOutcome: blind.size > 0 };
}

/** Shown when a stage may not be decided by this person. Generic on purpose: it says nothing about draws, ratings or outcomes. */
export const CANNOT_DECIDE_STAGE = "You can't record a decision on this stage.";

/**
 * Whether this person may decide this session's stage (decide.ts calls it). The blind rater of a stage cannot decide it, and
 * neither can anyone decide a stage that comes after one they are blind on, because they may not know it exists. Combined,
 * single-stage and legacy sessions are not restricted here (today's rules apply).
 */
export async function canDecide(db: Db, viewer: Viewer, candidate: Pick<Candidate, "id" | "applicationId" | "stageIndex">): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!candidate.applicationId) return { ok: true };
  const [app] = await db.select({ mode: applications.mode, stages: applications.stages }).from(applications).where(eq(applications.id, candidate.applicationId));
  if (!hasStages(app)) return { ok: true };
  const refuse = { ok: false as const, message: CANNOT_DECIDE_STAGE };
  if ((await loadRatings(db, candidate.id)).some((r) => r.role === "second" && sameRater(ratingBy(r), viewer))) return refuse;
  const b = await stageBlindness(db, candidate.applicationId, viewer);
  if (b.blindSessionIds.has(candidate.id)) return refuse;
  if (b.hideAfterStageIndex !== null && candidate.stageIndex >= b.hideAfterStageIndex) return refuse;
  return { ok: true };
}

/** Marks the second rating done once this person has rated every competency. Returns whether it is done. */
export async function completeSecondRatingIfFinished(db: Db, job: Pick<Job, "guide">, report: StoredReport | null, candidateId: string, rater: Viewer): Promise<boolean> {
  const rows = await loadRatings(db, candidateId);
  const mine = latestOwnRatings(rows.filter((r) => r.role === "second"), rater);
  // A stage session is finished when its own stage's competencies are rated, not every competency of the job's guide.
  const [row] = await db.select({ applicationId: candidates.applicationId, stageId: candidates.stageId, stageIndex: candidates.stageIndex }).from(candidates).where(eq(candidates.id, candidateId));
  const guide = row ? await loadSessionGuide(db, job, row) : job.guide;
  if (!requiredCompetencyIds({ guide }, report).every((id) => mine.has(id))) return false;
  await db.update(candidates).set({ secondRating: "done" }).where(and(eq(candidates.id, candidateId), eq(candidates.secondRating, "requested")));
  return true;
}
