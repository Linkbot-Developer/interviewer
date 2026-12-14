import { and, eq, isNull, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db";
import { applications, candidates } from "@/lib/db/schema";
import { cancelInvitations } from "@/lib/meetings/calendar";
import { recomputeRetention } from "@/lib/retention";
import { applicationActive, cancelSession, TOKEN_GRACE_MS, voidedLink } from "./links";
import { transition } from "./machine";
import { contextFor } from "./decide";
import type { StageResult } from "./types";

// Recruiter scheduling events: reschedule and cancel one stage. Both run the machine first, then write with a conditional
// statement, so a stale page becomes a refusal. Neither touches a decision (that is decide.ts).

const MAX_WINDOW_MS = 90 * 86_400_000;

async function load(db: Db, candidateId: string) {
  const [row] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!row || row.deletedAt) return null;
  const app = row.applicationId ? ((await db.select().from(applications).where(eq(applications.id, row.applicationId)))[0] ?? null) : null;
  if (app?.deletedAt) return null;
  const live = row.applicationId ? await db.select().from(candidates).where(and(eq(candidates.applicationId, row.applicationId), isNull(candidates.cancelledAt), isNull(candidates.deletedAt))) : [row];
  return { row, app, live };
}

/** Moves a stage's start window. UTC ms, ordered, not already past, at most 90 days long. A missed stage becomes open again when the new window is open now. */
export async function rescheduleStageRow(db: Db, candidateId: string, openAt: number, closeAt: number, actor: string, now = new Date()): Promise<StageResult> {
  if (!Number.isInteger(openAt) || !Number.isInteger(closeAt)) return { ok: false, error: "The times must be exact moments." };
  if (closeAt <= openAt) return { ok: false, error: "The window must close after it opens." };
  if (closeAt <= now.getTime()) return { ok: false, error: "The window must end in the future." };
  if (closeAt - openAt > MAX_WINDOW_MS) return { ok: false, error: "A window can be at most 90 days long." };
  const loaded = await load(db, candidateId);
  if (!loaded) return { ok: false, error: "Candidate not found." };
  const { row } = loaded;
  const { state, ctx } = contextFor(loaded, {});
  const result = transition(state, "recruiter_reschedule", { ...ctx, windowOpenNow: openAt <= now.getTime() && closeAt > now.getTime() });
  if ("refused" in result) return { ok: false, error: "That stage cannot be rescheduled now." };
  // The previous stage's window must end before this one starts (ordered windows across the application).
  if (row.applicationId) {
    for (const o of loaded.live) {
      if (o.id === row.id) continue;
      if (o.stageIndex < row.stageIndex && o.closeAt && o.status === "invited" && o.closeAt.getTime() > openAt) return { ok: false, error: "This stage must start after the previous stage's window ends." };
      if (o.stageIndex > row.stageIndex && o.openAt && o.status === "invited" && o.openAt.getTime() < closeAt) return { ok: false, error: "This stage must end before the next stage's window starts." };
    }
  }
  const updated = await db
    .update(candidates)
    .set({
      openAt: new Date(openAt),
      closeAt: new Date(closeAt),
      missedAt: null,
      tokenExpiresAt: sql`MAX(${candidates.tokenExpiresAt}, ${closeAt + TOKEN_GRACE_MS})`,
      // The old link (and the calendar invitation that carried it) belong to the old time: the link dies now and the stage
      // goes back to "unsent". The token is stored hashed, so a new invitation cannot be rebuilt: the recruiter re-sends with
      // sendNextLink, which issues a fresh link and creates the one new event.
      ...voidedLink(),
    })
    .where(and(eq(candidates.id, row.id), eq(candidates.status, "invited"), isNull(candidates.cancelledAt), isNull(candidates.deletedAt), row.applicationId ? applicationActive : undefined))
    .returning({ id: candidates.id });
  if (updated.length === 0) return { ok: false, error: "This stage changed while you were looking at it. Reload and try again." };
  // The calendar invitation names the old time: withdraw it. The new one is created by sendNextLink({ via: "calendar" }).
  await cancelInvitations(db, row.id, actor, { realId: true }).catch(() => undefined);
  if (row.applicationId) await recomputeRetention(db, row.applicationId, now).catch(() => undefined);
  await audit(db, { actor, action: "invite_adjusted", candidateId: row.id, jobId: row.jobId, detail: `stage ${row.stageIndex + 1} window moved` }).catch(() => undefined);
  return { ok: true };
}

/** Cancels one stage: its link stops working, a started session loses its cookie, and its calendar invitation is withdrawn. */
export async function cancelStageRow(db: Db, candidateId: string, actor: string, now = new Date()): Promise<StageResult> {
  const loaded = await load(db, candidateId);
  if (!loaded) return { ok: false, error: "Candidate not found." };
  const { row } = loaded;
  const { state, ctx } = contextFor(loaded, {});
  const result = transition(state, "recruiter_cancel", ctx);
  if ("refused" in result) return { ok: false, error: "That stage cannot be cancelled now." };
  if (!(await cancelSession(db, row.id, now))) return { ok: false, error: "This stage changed while you were looking at it. Reload and try again." };
  await cancelInvitations(db, row.id, actor, { realId: true }).catch(() => undefined);
  if (row.applicationId) await recomputeRetention(db, row.applicationId, now).catch(() => undefined);
  await audit(db, { actor, action: "invite_adjusted", candidateId: row.id, jobId: row.jobId, detail: `stage ${row.stageIndex + 1} cancelled` }).catch(() => undefined);
  return { ok: true };
}
