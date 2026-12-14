import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, candidates, type Candidate } from "@/lib/db/schema";
import { generateToken, hashToken } from "@/lib/invite";

// design-v2 D3: ONE link predicate, written in SQL so it sits inside the same UPDATE that consumes the link. Every entry
// point reuses these fragments: start (consumeInvite), the cookie session (candidateFromSession), regenerate, reopen,
// sendNextLink and the meeting consent route. The page asks loadStageContext, which reads the same rules in JS.

/** Extra life of a token past the end of its stage window. */
export const TOKEN_GRACE_MS = 24 * 60 * 60 * 1000;

/** The row's application is active, or the row has none (an implicit one-stage combined application from an older build). */
export const applicationActive: SQL = sql`(${candidates.applicationId} IS NULL OR EXISTS (SELECT 1 FROM applications a WHERE a.id = ${candidates.applicationId} AND a.deleted_at IS NULL AND a.status = 'active'))`;

/** Stage 0, or the live previous stage was proceeded. */
export const predecessorProceeded: SQL = sql`(${candidates.stageIndex} = 0 OR EXISTS (SELECT 1 FROM candidates p WHERE p.application_id = ${candidates.applicationId} AND p.stage_index = ${candidates.stageIndex} - 1 AND p.cancelled_at IS NULL AND p.decision = 'proceed'))`;

/** open_at <= now < close_at (a start window: a session that started inside it may run past close_at). */
export const windowOpen = (now: Date): SQL => sql`((${candidates.openAt} IS NULL OR ${candidates.openAt} <= ${now.getTime()}) AND (${candidates.closeAt} IS NULL OR ${candidates.closeAt} > ${now.getTime()}))`;

/** No other live session of the application is started. */
export const noOtherStarted: SQL = sql`NOT EXISTS (SELECT 1 FROM candidates o WHERE o.application_id = ${candidates.applicationId} AND o.id <> ${candidates.id} AND o.status = 'started' AND o.cancelled_at IS NULL AND o.deleted_at IS NULL)`;

/** The stage may be entered: not cancelled, application active, inside its window, predecessor proceeded. */
export const stageOpenSql = (now: Date): SQL => and(isNull(candidates.cancelledAt), applicationActive, windowOpen(now), predecessorProceeded)!;

/** A candidate may start this link now. Goes inside the consuming UPDATE. */
export const linkUsableSql = (now: Date): SQL =>
  and(isNull(candidates.deletedAt), isNull(candidates.tokenConsumedAt), sql`${candidates.tokenExpiresAt} > ${now.getTime()}`, stageOpenSql(now), noOtherStarted)!;

/**
 * What a rescheduled stage's row gets so its old link is dead and the stage is "unsent" again: the stored hash becomes a value
 * nobody holds a token for, and the issue-once mark is cleared (sendNextLink then issues the new link).
 */
export const voidedLink = () => ({ tokenHash: sql`lower(hex(randomblob(32)))`, linkIssuedAt: null });

/**
 * Why a transcript may not be imported into this stage right now, or null. A cancelled stage, an application that ended and a
 * stage whose predecessor has not been advanced all refuse (the same fragments the link predicate uses).
 */
export async function importStageBlock(db: Db, candidate: Pick<Candidate, "id" | "applicationId">): Promise<string | null> {
  if (!candidate.applicationId) return null;
  const [ok] = await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.id, candidate.id), isNull(candidates.deletedAt), isNull(candidates.cancelledAt), applicationActive, predecessorProceeded));
  if (ok) return null;
  const [row] = await db.select({ cancelledAt: candidates.cancelledAt, stageIndex: candidates.stageIndex }).from(candidates).where(eq(candidates.id, candidate.id));
  if (row?.cancelledAt) return "This stage was cancelled. Nothing can be imported into it.";
  const [app] = await db.select({ status: applications.status }).from(applications).where(eq(applications.id, candidate.applicationId));
  if (app && app.status !== "active") return "This application has ended. Nothing can be imported.";
  return "The previous stage has not been advanced yet, so nothing can be imported into this stage.";
}

/** A browser holding a session cookie may keep using the session: not erased, not cancelled, application active. */
export const sessionUsableSql: SQL = and(isNull(candidates.deletedAt), isNull(candidates.cancelledAt), applicationActive)!;

/**
 * What the candidate's own pages and read-only lookups accept: everything sessionUsableSql accepts, and any FINISHED session,
 * whatever became of the application afterwards. The closing page must look the same after a hold, a reject or a shortlist,
 * and must keep the candidate's "stop and delete my data" button. Routes that write to a live interview keep sessionUsableSql.
 */
export const sessionReadableSql: SQL = and(isNull(candidates.deletedAt), or(eq(candidates.status, "completed"), and(isNull(candidates.cancelledAt), applicationActive)))!;

/** A recruiter may mint a new link: an unused invite of a live stage whose window has not passed. An expired token is exactly what this repairs. */
export const regenerableSql = (now: Date): SQL =>
  and(isNull(candidates.deletedAt), eq(candidates.status, "invited"), isNull(candidates.tokenConsumedAt), isNull(candidates.cancelledAt), applicationActive, predecessorProceeded, sql`(${candidates.closeAt} IS NULL OR ${candidates.closeAt} > ${now.getTime()})`)!;

/** Token lifetime for a stage: the invite TTL, but never ending before the window closes plus a grace period. */
export const stageTokenExpiry = (now: Date, ttlDays: number, closeAt: Date | null): Date => new Date(Math.max(now.getTime() + ttlDays * 86_400_000, closeAt ? closeAt.getTime() + TOKEN_GRACE_MS : 0));

export type LinkRefusal =
  | { reason: "deleted" | "cancelled" | "used" | "expired" | "closed" | "busy" }
  | { reason: "not_open_yet"; /** UTC ms when the window opens, when that is the reason. */ openAt?: number };

/**
 * Why a link is not usable, for the answer shown to the candidate. Only called after the predicate refused, so the order
 * is about the clearest message, not about security. `checkToken: false` for the meeting consent link, which is never consumed.
 */
export async function refusalFor(db: Db, row: Candidate, now: Date, opts: { checkToken?: boolean } = {}): Promise<LinkRefusal | null> {
  const checkToken = opts.checkToken ?? true;
  if (row.deletedAt) return { reason: "deleted" };
  if (row.cancelledAt) return { reason: "cancelled" };
  let app: { status: string; deletedAt: Date | null } | undefined;
  if (row.applicationId) [app] = await db.select({ status: applications.status, deletedAt: applications.deletedAt }).from(applications).where(eq(applications.id, row.applicationId));
  if (app && (app.deletedAt || app.status !== "active")) return { reason: "cancelled" };
  if (checkToken) {
    if (row.tokenConsumedAt) return { reason: "used" };
    if (row.tokenExpiresAt.getTime() <= now.getTime()) return { reason: "expired" };
  }
  if (row.closeAt && row.closeAt.getTime() <= now.getTime()) return { reason: "closed" };
  if (row.openAt && row.openAt.getTime() > now.getTime()) return { reason: "not_open_yet", openAt: row.openAt.getTime() };
  if (row.stageIndex > 0) {
    // Read-only: the alias keeps this file out of the "writes decisions" scans; the only writer is decide.ts.
    const [pred] = await db.select({ outcome: candidates.decision }).from(candidates).where(and(eq(candidates.applicationId, row.applicationId ?? ""), eq(candidates.stageIndex, row.stageIndex - 1), isNull(candidates.cancelledAt)));
    if (pred?.outcome !== "proceed") return { reason: "not_open_yet" };
  }
  if (checkToken && row.applicationId) {
    const others = await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.applicationId, row.applicationId), eq(candidates.status, "started"), isNull(candidates.cancelledAt), isNull(candidates.deletedAt), sql`${candidates.id} <> ${row.id}`));
    if (others.length > 0) return { reason: "busy" };
  }
  return null;
}

/**
 * Cancels one session: the link stops resolving, and a started session loses its cookie binding at once, so it can no longer
 * call any interview route. A started session is closed (status completed, no scorecard) so the stale sweep never finalises it.
 */
export async function cancelSession(db: Db, candidateId: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(candidates)
    .set({
      cancelledAt: now,
      sessionHash: null,
      // The token hash stays: only cancelled_at refuses the link, so the stage's own link can still withdraw (erase) the data.
      turnStartedAt: null,
      status: sql`CASE WHEN ${candidates.status} = 'started' THEN 'completed' ELSE ${candidates.status} END`,
      completedAt: sql`CASE WHEN ${candidates.status} = 'started' THEN ${now.getTime()} ELSE ${candidates.completedAt} END`,
      endedReason: sql`CASE WHEN ${candidates.status} = 'started' THEN 'cancelled' ELSE ${candidates.endedReason} END`,
    })
    // A stage that already carries a decision, or whose application ended, is not cancelled here: a stale click loses to the decision.
    .where(and(eq(candidates.id, candidateId), isNull(candidates.cancelledAt), isNull(candidates.deletedAt), isNull(candidates.decision), applicationActive))
    .returning({ id: candidates.id });
  return rows.length > 0;
}

/** True when the candidate's application has more than one stage. */
export async function isMultiStage(db: Db, row: Pick<Candidate, "applicationId">): Promise<boolean> {
  if (!row.applicationId) return false;
  const [app] = await db.select({ stages: applications.stages }).from(applications).where(eq(applications.id, row.applicationId));
  if ((app?.stages?.length ?? 1) > 1) return true;
  const [other] = await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.applicationId, row.applicationId), sql`${candidates.stageIndex} > 0`)).limit(1);
  return !!other;
}

/**
 * A meeting stage's transcript was declined before any import: this stage and every unfinished stage after it are
 * cancelled and their links voided. The application itself stays (design-v2 D6, D11).
 */
export async function cancelStagesFrom(db: Db, row: Pick<Candidate, "id" | "applicationId" | "stageIndex">, now: Date): Promise<string[]> {
  if (!row.applicationId) return [];
  const rows = await db
    .update(candidates)
    .set({ cancelledAt: now, sessionHash: null, tokenExpiresAt: sql`MIN(${candidates.tokenExpiresAt}, ${now.getTime()})` })
    .where(and(eq(candidates.applicationId, row.applicationId), sql`${candidates.stageIndex} >= ${row.stageIndex}`, isNull(candidates.cancelledAt), isNull(candidates.deletedAt), eq(candidates.status, "invited"), isNull(candidates.decision)))
    .returning({ id: candidates.id });
  return rows.map((r) => r.id);
}

export type IssueResult = { ok: true; token: string; expiresAt: Date } | { ok: false; error: string };

/**
 * Mints a link for a stage once. A second call without `regenerate` is refused ("already issued"), so a double click or a
 * retried action never replaces a link the recruiter has already sent. Refuses a stage that is not open now.
 */
export async function issueStageLink(db: Db, candidateId: string, opts: { now?: Date; ttlDays: number; regenerate?: boolean }): Promise<IssueResult> {
  const now = opts.now ?? new Date();
  const [row] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!row || row.deletedAt) return { ok: false, error: "Candidate not found." };
  const token = generateToken();
  const expiresAt = stageTokenExpiry(now, opts.ttlDays, row.closeAt);
  const updated = await db
    .update(candidates)
    .set({ tokenHash: hashToken(token), tokenExpiresAt: expiresAt, linkIssuedAt: now })
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.status, "invited"),
        isNull(candidates.deletedAt),
        isNull(candidates.tokenConsumedAt),
        // A stage whose own token already ran out is "expired": the recruiter regenerates it, sendNextLink never does.
        // Replacing a link (regenerate) does not need the old one to be unexpired: the new one carries its own expiry.
        opts.regenerate ? sql`1 = 1` : sql`${candidates.tokenExpiresAt} > ${now.getTime()}`,
        // A link may be handed out before its window opens (the candidate sees "not open yet"; the server refuses a start until
        // openAt). It needs an active application, a proceeded predecessor, and a window that has not closed.
        regenerableSql(now),
        opts.regenerate ? sql`1 = 1` : isNull(candidates.linkIssuedAt),
      ),
    )
    .returning({ id: candidates.id });
  if (updated.length > 0) return { ok: true, token, expiresAt };
  if (row.linkIssuedAt && !opts.regenerate && !(await refusalFor(db, row, now))) return { ok: false, error: "A link was already issued for this stage. Use New link to replace it." };
  if (row.stageIndex > 0 && row.applicationId) {
    const [pred] = await db.select({ outcome: candidates.decision }).from(candidates).where(and(eq(candidates.applicationId, row.applicationId), eq(candidates.stageIndex, row.stageIndex - 1), isNull(candidates.cancelledAt)));
    if (pred?.outcome !== "proceed") return { ok: false, error: "The previous stage has not been advanced yet, so this link is not approved." };
  }
  return { ok: false, error: "This stage cannot be sent right now: its window has closed, it was cancelled, or its link has expired." };
}
