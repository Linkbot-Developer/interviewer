import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { aiViews, applications, candidates, ratings, type Candidate, type Job, type Rating } from "../db/schema";
import { newId } from "../ids";
import { hasStages, loadSessionGuide } from "../stages/guide";
import type { StoredReport } from "../report/schema";
import { SECOND_RATING_SHARE, secondRatingDraw } from "./second-rating";
import { ratingBy, requiredCompetencyIds, sameRater, viewerKey, latestOwnRatings, type Viewer } from "./visibility";

type RaterRow = Pick<Rating, "role" | "raterEmail" | "raterUserId">;

/** Every rating row for a candidate, oldest first. */
export const loadRatings = (db: Db, candidateId: string) =>
  db.select().from(ratings).where(eq(ratings.candidateId, candidateId)).orderBy(asc(ratings.createdAt), asc(ratings.id));

/** True when this viewer saved any of these rows, in the given role when one is named. */
export const hasRated = (rows: RaterRow[], viewer: Viewer, role?: Rating["role"]) => rows.some((r) => (role === undefined || r.role === role) && sameRater(ratingBy(r), viewer));

/** True while this interview waits for a blind second rating and this person did not rate it first. */
export async function isBlindSecondRater(db: Db, candidate: Pick<Candidate, "id" | "secondRating">, viewer: Viewer): Promise<boolean> {
  if (candidate.secondRating !== "requested") return false;
  return !hasRated(await loadRatings(db, candidate.id), viewer, "first");
}

/** Records the first time this viewer is shown AI numbers for each candidate, skipping erased candidates. */
export async function recordAiViews(db: Db, candidateIds: string[], viewer: Viewer, now = new Date()): Promise<void> {
  if (candidateIds.length === 0) return;
  const ids = sql.join(candidateIds.map((id) => sql`${id}`), sql`, `);
  await db.run(
    sql`INSERT OR IGNORE INTO ai_views (id, candidate_id, viewer_key, first_at)
        SELECT lower(hex(randomblob(16))), c.id, ${viewerKey(viewer)}, ${now.getTime()} FROM candidates c WHERE c.id IN (${ids}) AND c.deleted_at IS NULL`,
  );
}

export const recordAiView = (db: Db, candidateId: string, viewer: Viewer, now = new Date()) => recordAiViews(db, [candidateId], viewer, now);

export const DRAWN_FOR_SECOND_RATING = "This interview is drawn for a blind second rating. Rate it from the second-rating queue.";
const SECOND_RATER_CANNOT_RATE_FIRST = "You gave the second rating on this interview, so you cannot also rate it first.";

/** Why this person may not save a first-role rating on this interview right now, or null if they may. */
export async function firstRatingRefusal(db: Db, candidate: Pick<Candidate, "id" | "secondRating">, rater: Viewer): Promise<string | null> {
  const rows = await loadRatings(db, candidate.id);
  if (hasRated(rows, rater, "second")) return SECOND_RATER_CANNOT_RATE_FIRST;
  if (candidate.secondRating === "requested" && !hasRated(rows, rater, "first")) return DRAWN_FOR_SECOND_RATING;
  return null;
}

async function firstAiView(db: Db, candidateId: string, viewer: Viewer): Promise<Date | null> {
  const [row] = await db.select().from(aiViews).where(and(eq(aiViews.candidateId, candidateId), eq(aiViews.viewerKey, viewerKey(viewer))));
  return row?.firstAt ?? null;
}

type SaveRating = {
  candidate: Pick<Candidate, "id" | "jobId" | "secondRatingDraw" | "secondRating">;
  competencyId: string;
  score: number | null;
  rater: Viewer;
  role: Rating["role"];
  legacyScores?: Record<string, number>;
  now?: Date;
};

/**
 * Appends one rating, only while the candidate is not erased. In the same batch the first rating makes the
 * second-rating draw once, and a lone first rater's JSON score copy is refreshed unless the interview was drawn.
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
  const newDraw = input.candidate.secondRatingDraw === null ? secondRatingDraw(input.candidate.id) : null;
  const drawn = newDraw === null ? input.candidate.secondRating !== null : newDraw < SECOND_RATING_SHARE;
  if (input.role === "first" && newDraw !== null) {
    statements.push(
      db
        .update(candidates)
        .set({ secondRatingDraw: newDraw, secondRating: newDraw < SECOND_RATING_SHARE ? "requested" : null })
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

export type StageBlindness = {
  hiddenSessionIds: Set<string>;
  blindSessionIds: Set<string>;
  hideAfterStageIndex: number | null;
  hideApplicationOutcome: boolean;
};

/**
 * What this viewer may not open across one application's stages: sessions hidden until they rate a completed stage,
 * sessions where they are a blind second rater, and the first stage index from which later stages are invisible.
 */
export async function stageBlindness(db: Db, applicationId: string, viewer: Viewer): Promise<StageBlindness> {
  const sessions = await db
    .select({ id: candidates.id, stageIndex: candidates.stageIndex, status: candidates.status, secondRating: candidates.secondRating })
    .from(candidates)
    .where(and(eq(candidates.applicationId, applicationId), isNull(candidates.cancelledAt), isNull(candidates.deletedAt)))
    .orderBy(asc(candidates.stageIndex));
  const completed = sessions.filter((s) => s.status === "completed");
  const mine =
    completed.length === 0
      ? []
      : (
          await db
            .select({ candidateId: ratings.candidateId, role: ratings.role, raterEmail: ratings.raterEmail, raterUserId: ratings.raterUserId })
            .from(ratings)
            .where(inArray(ratings.candidateId, completed.map((s) => s.id)))
        ).filter((r) => sameRater(ratingBy(r), viewer));
  const ratedAny = new Set(mine.map((r) => r.candidateId));
  const ratedFirst = new Set(mine.filter((r) => r.role === "first").map((r) => r.candidateId));
  const anchors = new Set<string>();
  const blind = new Set<string>();
  for (const s of completed) {
    if (s.secondRating === "requested" && !ratedFirst.has(s.id)) {
      blind.add(s.id);
      anchors.add(s.id);
    }
    if (!ratedAny.has(s.id)) anchors.add(s.id);
  }
  const hidden = new Set<string>();
  for (const t of sessions) {
    for (const a of anchors) if (a !== t.id && (blind.has(a) || !anchors.has(t.id))) hidden.add(t.id);
  }
  const blindIndexes = sessions.filter((s) => blind.has(s.id)).map((s) => s.stageIndex);
  return { hiddenSessionIds: hidden, blindSessionIds: blind, hideAfterStageIndex: blindIndexes.length ? Math.min(...blindIndexes) : null, hideApplicationOutcome: blind.size > 0 };
}

export const CANNOT_DECIDE_STAGE = "You can't record a decision on this stage.";

/** Whether this person may decide this session's stage. Sessions outside a staged application are not restricted here. */
export async function canDecide(db: Db, viewer: Viewer, candidate: Pick<Candidate, "id" | "applicationId" | "stageIndex">): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!candidate.applicationId) return { ok: true };
  const [app] = await db.select({ mode: applications.mode, stages: applications.stages }).from(applications).where(eq(applications.id, candidate.applicationId));
  if (!hasStages(app)) return { ok: true };
  const refuse = { ok: false as const, message: CANNOT_DECIDE_STAGE };
  if (hasRated(await loadRatings(db, candidate.id), viewer, "second")) return refuse;
  const b = await stageBlindness(db, candidate.applicationId, viewer);
  if (b.blindSessionIds.has(candidate.id)) return refuse;
  if (b.hideAfterStageIndex !== null && candidate.stageIndex >= b.hideAfterStageIndex) return refuse;
  return { ok: true };
}

/** Marks the second rating done once this person has rated every competency of the session's guide. Returns whether it is done. */
export async function completeSecondRatingIfFinished(db: Db, job: Pick<Job, "guide">, report: StoredReport | null, candidateId: string, rater: Viewer): Promise<boolean> {
  const rows = await loadRatings(db, candidateId);
  const mine = latestOwnRatings(rows.filter((r) => r.role === "second"), rater);
  const [row] = await db.select({ applicationId: candidates.applicationId, stageId: candidates.stageId, stageIndex: candidates.stageIndex }).from(candidates).where(eq(candidates.id, candidateId));
  const guide = row ? await loadSessionGuide(db, job, row) : job.guide;
  if (!requiredCompetencyIds({ guide }, report).every((id) => mine.has(id))) return false;
  await db.update(candidates).set({ secondRating: "done" }).where(and(eq(candidates.id, candidateId), eq(candidates.secondRating, "requested")));
  return true;
}
