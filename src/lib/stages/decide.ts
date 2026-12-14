import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db";
import { applications, candidates, type Candidate } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { generateToken, hashToken } from "@/lib/invite";
import { cancelInvitations } from "@/lib/meetings/calendar";
import { recomputeRetention } from "@/lib/retention";
import { canDecide } from "@/lib/review/ledger";
import { inviteTtlDays } from "@/lib/env";
import { applicationActive, TOKEN_GRACE_MS } from "./links";
import { transition, type RefusalReason, type StageCtx } from "./machine";
import { effectiveState } from "./state";
import type { DecideOpts, StageEvent, StageState } from "./types";

// design-v2 D4: the ONLY writer of decision, decision_at, decision_by, unlocked_at, unlocked_by, applications.status, the
// cancel cascade, and of any session with stage_index > 0. tests/sysdesign/stages-source-scan.test.ts keeps it that way.
//
// Every decision is ONE db.batch of conditional statements. The first statement carries the compare-and-set on the decision
// ("WHERE decision IS <what I read>"); every later statement is guarded by EXISTS(my decision row), so a reader that lost a
// race changes nothing, and the unique index on (application, stage) makes a second "next stage" impossible anyway.

export type DecideEvent = Extract<StageEvent, "recruiter_advance" | "recruiter_hold" | "recruiter_reject" | "recruiter_shortlist" | "recruiter_clear_decision">;
export type DecideResult = { ok: true; state: StageState; nextCandidateId?: string } | { ok: false; reason: RefusalReason | "not_found" | "changed" | "not_allowed"; error: string };

const MESSAGES: Record<RefusalReason | "not_found" | "changed", string> = {
  not_found: "Candidate not found.",
  changed: "This candidate changed while you were looking at it. Reload and try again.",
  application_closed: "This application is closed.",
  wrong_state: "That is not possible for this stage right now.",
  predecessor_not_proceeded: "The previous stage has not been advanced.",
  final_stage: "This is the last stage: use Shortlist instead of Advance.",
  not_final_stage: "Only the last stage can be shortlisted. Advance this stage instead.",
  confirmation_required: "Confirm what rejecting cancels before rejecting.",
  acknowledgement_required: "This interview ended early. Acknowledge that before deciding.",
  next_stage_started: "The next stage has already started.",
  meeting_stage: "Not available for a meeting stage.",
  not_meeting_stage: "Only for a meeting stage.",
  no_consent: "The candidate has not agreed to transcript processing.",
  multi_stage_only: "Only for a multi-stage application.",
  single_stage_only: "A decision on a multi-stage application cannot be cleared.",
  start_window_only: "A started session is not affected by its window.",
  another_session_started: "Another session of this application is running.",
};

const TARGET: Record<DecideEvent, Candidate["decision"]> = {
  recruiter_advance: "proceed",
  recruiter_hold: "hold",
  recruiter_reject: "reject",
  recruiter_shortlist: "shortlist",
  recruiter_clear_decision: null,
};

const EVENT_OF: Record<"proceed" | "hold" | "reject" | "shortlist", DecideEvent> = { proceed: "recruiter_advance", hold: "recruiter_hold", reject: "recruiter_reject", shortlist: "recruiter_shortlist" };
export const decideEventFor = (decision: keyof typeof EVENT_OF) => EVENT_OF[decision];

export type Loaded = {
  row: Candidate;
  app: typeof applications.$inferSelect | null;
  live: Candidate[];
};

async function load(db: Db, candidateId: string): Promise<Loaded | null> {
  const [row] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
  if (!row || row.deletedAt) return null;
  const app = row.applicationId ? ((await db.select().from(applications).where(eq(applications.id, row.applicationId)))[0] ?? null) : null;
  if (app?.deletedAt) return null;
  const live = row.applicationId ? await db.select().from(candidates).where(and(eq(candidates.applicationId, row.applicationId), isNull(candidates.cancelledAt), isNull(candidates.deletedAt))).orderBy(asc(candidates.stageIndex)) : [row];
  return { row, app, live };
}

/** Builds the machine's context from what was read. Exported for the walk test against real actions. */
export function contextFor(l: Loaded, opts: DecideOpts): { state: StageState; ctx: StageCtx } {
  const { row, app, live } = l;
  const stageCount = Math.max(app?.stages?.length ?? 1, new Set(live.map((c) => c.stageIndex)).size, 1);
  const pred = row.stageIndex === 0 ? null : live.find((c) => c.stageIndex === row.stageIndex - 1);
  const predecessorProceeded = row.stageIndex === 0 || pred?.decision === "proceed";
  const next = live.find((c) => c.stageIndex === row.stageIndex + 1);
  const state = effectiveState(row, app, predecessorProceeded, new Date());
  const ctx: StageCtx = {
    mode: app?.mode ?? "combined",
    isFinal: row.stageIndex >= stageCount - 1,
    singleStage: stageCount === 1,
    kind: row.kind,
    predecessorProceeded,
    nextStageStarted: !!next && (next.status !== "invited" || !!next.tokenConsumedAt),
    interrupted: row.status === "completed" && (row.endedReason === "connection_lost" || row.endedReason === "time_limit"),
    acknowledged: opts.acknowledged,
    confirmed: opts.confirmed,
    applicationRejected: app ? app.status === "rejected" : false,
    applicationClosed: app ? app.status === "closed" : false,
    hasConsent: !!row.consentAt,
  };
  return { state, ctx };
}

/** UPDATE ... SET cancelled_at for sessions of an application, voiding their links and freeing a started session's cookie. */
const cancelSql = (now: Date, where: SQL) =>
  sql`UPDATE candidates SET cancelled_at = ${now.getTime()}, session_hash = NULL, token_expires_at = MIN(token_expires_at, ${now.getTime()}),
        status = CASE WHEN status = 'started' THEN 'completed' ELSE status END,
        completed_at = CASE WHEN status = 'started' THEN ${now.getTime()} ELSE completed_at END,
        ended_reason = CASE WHEN status = 'started' THEN 'cancelled' ELSE ended_reason END
      WHERE cancelled_at IS NULL AND deleted_at IS NULL AND ${where}`;

/** A strictly increasing millisecond stamp, so two decisions of one process never carry the same decision_at: that is what tells a winner from a loser. */
let lastStamp = 0;
const uniqueNow = (): Date => {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return new Date(lastStamp);
};

/**
 * Runs one recruiter decision. `actor` is the recruiter's email. Returns a refusal in plain words when the machine or a
 * compare-and-set says no; never throws for a lost race.
 */
export async function decide(db: Db, candidateId: string, event: DecideEvent, actor: string, opts: DecideOpts = {}): Promise<DecideResult> {
  const loaded = await load(db, candidateId);
  if (!loaded) return { ok: false, reason: "not_found", error: MESSAGES.not_found };
  const { row, app } = loaded;
  // Before the machine and before any write: a blind rater of this stage (or of an earlier one) may not decide it, and is
  // told nothing about why (ledger.canDecide's message is generic on purpose).
  const allowed = await canDecide(db, { email: actor, userId: opts.userId ?? null }, row);
  if (!allowed.ok) return { ok: false, reason: "not_allowed", error: allowed.message };
  const ctxd = contextFor(loaded, opts);
  const { ctx } = ctxd;
  // A one-stage decision can be changed straight to another (today's behaviour): ask the machine from the cleared state, write
  // old -> new in one conditional batch. A refusal leaves the old decision exactly as it was.
  const replace = !!opts.replace && ctx.singleStage && !!row.decision && event !== "recruiter_clear_decision";
  const state: StageState = replace ? "completed" : ctxd.state;
  // Today's single-session behaviour: only a finished interview carries a decision.
  if (ctx.singleStage && row.status !== "completed" && event !== "recruiter_clear_decision") return { ok: false, reason: "wrong_state", error: MESSAGES.wrong_state };
  const result = transition(state, event, replace ? { ...ctx, applicationRejected: false } : ctx); // a CLOSED application stays refused (only active, rejected, shortlisted may be changed)
  if ("refused" in result) return { ok: false, reason: result.reason, error: MESSAGES[result.reason] };

  const now = uniqueNow();
  const t = now.getTime();
  const target = TARGET[event];
  const effects = new Set(result.effects);
  const appId = row.applicationId;
  // The decision I am about to write, as a guard for every later statement of the batch.
  const mine = target === null
    ? sql`EXISTS (SELECT 1 FROM candidates d WHERE d.id = ${row.id} AND d.decision IS NULL AND d.deleted_at IS NULL)`
    : sql`EXISTS (SELECT 1 FROM candidates d WHERE d.id = ${row.id} AND d.decision = ${target} AND d.decision_at = ${t} AND d.decision_by = ${actor})`;

  const statements: Array<ReturnType<Db["update"]> | ReturnType<Db["run"]>> = [];
  const expected = row.decision;
  // 1) the compare-and-set on the decision itself
  const casWhere = and(
    eq(candidates.id, row.id),
    expected === null ? isNull(candidates.decision) : eq(candidates.decision, expected),
    isNull(candidates.cancelledAt),
    isNull(candidates.deletedAt),
    // The session is still in the state the machine was asked about (a reopen between the read and the write refuses).
    eq(candidates.status, row.status),
    // Clearing a single-stage decision is allowed after a reject or a shortlist, so it does not need an active application.
    appId && !effects.has("clear_decision") && !replace ? applicationActive : undefined,
    // A change replaces a reject or shortlist, so the application may be rejected or shortlisted, but never closed or erased.
    appId && replace ? sql`EXISTS (SELECT 1 FROM applications a WHERE a.id = ${appId} AND a.deleted_at IS NULL AND a.status IN ('active','rejected','shortlisted'))` : undefined,
    // Hold after Proceed only while the next stage has not started.
    event === "recruiter_hold" && expected === "proceed" && appId
      ? sql`NOT EXISTS (SELECT 1 FROM candidates n WHERE n.application_id = ${appId} AND n.stage_index = ${row.stageIndex + 1} AND n.cancelled_at IS NULL AND (n.status <> 'invited' OR n.token_consumed_at IS NOT NULL))`
      : undefined,
  );
  if (effects.has("set_decision")) {
    statements.push(db.update(candidates).set({ decision: target, decisionAt: now, decisionBy: actor }).where(casWhere) as never);
  } else if (effects.has("clear_decision")) {
    // A one-stage application goes back to active, guarded by the same decision the clear is guarded by (it is still in place here).
    if (appId) statements.push(db.run(sql`UPDATE applications SET status = 'active', closed_at = NULL WHERE id = ${appId} AND status IN ('rejected','shortlisted') AND EXISTS (SELECT 1 FROM candidates d WHERE d.id = ${row.id} AND d.decision IS ${expected})`) as never);
    statements.push(db.update(candidates).set({ decision: null, decisionAt: null, decisionBy: null }).where(casWhere) as never);
  }

  // 2) the cascade, each statement guarded by "my decision is in place"
  if (appId) {
    // Replacing a reject or shortlist: the one-stage application goes back to active first, then takes the new outcome.
    if (replace) statements.push(db.run(sql`UPDATE applications SET status = 'active', closed_at = NULL WHERE id = ${appId} AND status IN ('rejected','shortlisted') AND ${mine}`) as never);
    if (effects.has("application_rejected")) {
      statements.push(db.run(sql`UPDATE applications SET status = 'rejected', closed_at = ${t} WHERE id = ${appId} AND status = 'active' AND ${mine}`) as never);
    }
    if (effects.has("application_shortlisted")) {
      statements.push(db.run(sql`UPDATE applications SET status = 'shortlisted', closed_at = ${t} WHERE id = ${appId} AND status = 'active' AND ${mine}`) as never);
    }
    if (effects.has("cancel_other_sessions")) {
      statements.push(db.run(cancelSql(now, sql`application_id = ${appId} AND id <> ${row.id} AND (status IN ('invited','started')) AND decision IS NULL AND ${mine}`)) as never);
    }
    if (effects.has("cancel_next_stage")) {
      statements.push(db.run(cancelSql(now, sql`application_id = ${appId} AND stage_index = ${row.stageIndex + 1} AND status = 'invited' AND token_consumed_at IS NULL AND ${mine}`)) as never);
    }
    if (effects.has("create_next_stage") && app) {
      const next = nextStageInsert(db, loaded, now, actor, mine);
      if (next) statements.push(next as never);
    }
  }
  if (statements.length === 0) return { ok: false, reason: "wrong_state", error: MESSAGES.wrong_state };

  try {
    await db.batch(statements as never);
  } catch {
    // The unique index on (application, stage) is the last line of defence: a loser of a double Advance lands here.
    return { ok: false, reason: "changed", error: MESSAGES.changed };
  }

  // Did my decision land? Re-read; a loser sees someone else's decision (or none) and gets a refusal.
  const [after] = await db.select().from(candidates).where(eq(candidates.id, row.id));
  const landed = target === null ? after?.decision === null && expected !== null : after?.decision === target && after.decisionBy === actor && after.decisionAt?.getTime() === t;
  if (!landed) return { ok: false, reason: "changed", error: MESSAGES.changed };

  let nextCandidateId: string | undefined;
  if (appId && effects.has("create_next_stage")) {
    const [n] = await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.applicationId, appId), eq(candidates.stageIndex, row.stageIndex + 1), isNull(candidates.cancelledAt)));
    nextCandidateId = n?.id;
  }

  // Outside the batch: the calendar is another system, and retention is recomputed from the rows as they now are.
  if (appId && (effects.has("cancel_calendar") || effects.has("void_links"))) {
    const cancelled = await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.applicationId, appId), sql`${candidates.cancelledAt} = ${t}`));
    for (const c of cancelled) await cancelInvitations(db, c.id, actor, { quiet: false, realId: true }).catch(() => undefined);
  }
  if (appId) await recomputeRetention(db, appId, now).catch(() => undefined);
  await audit(db, { actor, action: "decision_set", candidateId: row.id, jobId: row.jobId, detail: `${expected ?? "none"} → ${target ?? "none"} (stage ${row.stageIndex + 1}${effects.has("cancel_other_sessions") ? ", application ended" : ""})` }).catch(() => undefined);
  return { ok: true, state: result.next, nextCandidateId };
}

/** The INSERT of stage N+1, conditional on the decision being in place and on no live row at that index. */
function nextStageInsert(db: Db, l: Loaded, now: Date, actor: string, mine: SQL) {
  const { row, app } = l;
  if (!app || !row.applicationId) return null;
  const idx = row.stageIndex + 1;
  const def = app.stages?.[idx];
  if (!def) return null;
  const gated = app.mode === "gated";
  const t = now.getTime();
  const expires = t + inviteTtlDays() * 86_400_000;
  // The link is minted later by sendNextLink; the stored hash is a throwaway nobody holds.
  const throwaway = hashToken(generateToken());
  const id = newId();
  return db.run(sql`
    INSERT INTO candidates (id, job_id, name, email, token_hash, token_expires_at, status, kind, meeting_provider, time_factor, allow_text, created_at,
                            application_id, stage_index, stage_id, open_at, close_at, unlocked_at, unlocked_by, purge_after)
    SELECT ${id}, c.job_id, c.name, c.email, ${throwaway},
           MAX(${expires}, COALESCE((SELECT x.close_at FROM candidates x WHERE x.application_id = c.application_id AND x.stage_index = ${idx} AND x.cancelled_at IS NOT NULL ORDER BY x.cancelled_at DESC LIMIT 1), 0) + ${TOKEN_GRACE_MS}),
           'invited', ${def.kind}, ${def.kind === "meeting" ? (def.provider ?? null) : null}, c.time_factor, c.allow_text, ${t},
           c.application_id, ${idx}, ${def.id},
           (SELECT x.open_at FROM candidates x WHERE x.application_id = c.application_id AND x.stage_index = ${idx} AND x.cancelled_at IS NOT NULL ORDER BY x.cancelled_at DESC LIMIT 1),
           (SELECT x.close_at FROM candidates x WHERE x.application_id = c.application_id AND x.stage_index = ${idx} AND x.cancelled_at IS NOT NULL ORDER BY x.cancelled_at DESC LIMIT 1),
           ${gated ? t : null}, ${gated ? actor : null}, c.purge_after
    FROM candidates c
    WHERE c.id = ${row.id}
      AND ${mine}
      AND NOT EXISTS (SELECT 1 FROM candidates n WHERE n.application_id = c.application_id AND n.stage_index = ${idx} AND n.cancelled_at IS NULL)
      AND EXISTS (SELECT 1 FROM applications a WHERE a.id = c.application_id AND a.status = 'active' AND a.deleted_at IS NULL)`);
}

/** Closes an application without a decision ("close without decision"). Sole writer of status 'closed'. */
export async function closeApplication(db: Db, candidateId: string, actor: string, opts: { userId?: string | null } = {}): Promise<DecideResult> {
  const loaded = await load(db, candidateId);
  if (!loaded) return { ok: false, reason: "not_found", error: MESSAGES.not_found };
  const { row } = loaded;
  const allowed = await canDecide(db, { email: actor, userId: opts.userId ?? null }, row);
  if (!allowed.ok) return { ok: false, reason: "not_allowed", error: allowed.message };
  const { state, ctx } = contextFor(loaded, {});
  const result = transition(state, "recruiter_close_application", ctx);
  if ("refused" in result) return { ok: false, reason: result.reason, error: MESSAGES[result.reason] };
  if (!row.applicationId) return { ok: false, reason: "multi_stage_only", error: MESSAGES.multi_stage_only };
  const now = new Date();
  const t = now.getTime();
  const appId = row.applicationId;
  const active = sql`EXISTS (SELECT 1 FROM applications a WHERE a.id = ${appId} AND a.status = 'active' AND a.deleted_at IS NULL)`;
  await db.batch([
    db.run(cancelSql(now, sql`application_id = ${appId} AND status IN ('invited','started') AND decision IS NULL AND ${active}`)) as never,
    db.run(sql`UPDATE applications SET status = 'closed', closed_at = ${t} WHERE id = ${appId} AND status = 'active'`) as never,
  ] as never);
  const [a] = await db.select({ status: applications.status }).from(applications).where(eq(applications.id, appId));
  if (a?.status !== "closed") return { ok: false, reason: "changed", error: MESSAGES.changed };
  const cancelled = await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.applicationId, appId), sql`${candidates.cancelledAt} = ${t}`));
  for (const c of cancelled) await cancelInvitations(db, c.id, actor, { realId: true }).catch(() => undefined);
  await recomputeRetention(db, appId, now).catch(() => undefined);
  await audit(db, { actor, action: "decision_set", candidateId: row.id, jobId: row.jobId, detail: "application closed without decision" }).catch(() => undefined);
  return { ok: true, state: result.next };
}
