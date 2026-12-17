import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db";
import { loadCandidate } from "@/lib/db/load";
import { applications, candidates, type Candidate } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { generateToken, hashToken } from "@/lib/invite";
import { cancelInvitations } from "@/lib/meetings/calendar";
import { recomputeRetention } from "@/lib/retention";
import { canDecide } from "@/lib/review/ledger";
import { inviteTtlDays } from "@/lib/env";
import { contextFor, loadSession, type Loaded } from "./decision-context";
import { applicationActive, TOKEN_GRACE_MS } from "./links";
import { transition, type RefusalReason } from "./machine";
import type { DecideOpts, StageEvent, StageState } from "./types";
import { DAY_MS } from "@/lib/time-units";

// The one writer of decisions, application status, the cancel cascade and later-stage sessions. Each decision is one db.batch:
// the first statement compares-and-sets the decision, and every later statement runs only while that decision is in place.

export type DecideEvent = Extract<StageEvent, "recruiter_advance" | "recruiter_hold" | "recruiter_reject" | "recruiter_shortlist" | "recruiter_clear_decision">;
type Refusal = RefusalReason | "not_found" | "changed";
type DecideResult = { ok: true; state: StageState; nextCandidateId?: string } | { ok: false; reason: Refusal | "not_allowed"; error: string };
type Statement = Parameters<Db["batch"]>[0][number];

const MESSAGES: Record<Refusal, string> = {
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

const refuse = (reason: Refusal): DecideResult => ({ ok: false, reason, error: MESSAGES[reason] });

const TARGET: Record<DecideEvent, Candidate["decision"]> = {
  recruiter_advance: "proceed",
  recruiter_hold: "hold",
  recruiter_reject: "reject",
  recruiter_shortlist: "shortlist",
  recruiter_clear_decision: null,
};

const EVENT_OF: Record<"proceed" | "hold" | "reject" | "shortlist", DecideEvent> = { proceed: "recruiter_advance", hold: "recruiter_hold", reject: "recruiter_reject", shortlist: "recruiter_shortlist" };
export const decideEventFor = (decision: keyof typeof EVENT_OF) => EVENT_OF[decision];

/** Loads the session and checks that `actor` may decide it. */
async function loadForDecider(db: Db, candidateId: string, actor: string, userId: string | null | undefined): Promise<Loaded | DecideResult> {
  const loaded = await loadSession(db, candidateId);
  if (!loaded) return refuse("not_found");
  const allowed = await canDecide(db, { email: actor, userId: userId ?? null }, loaded.row);
  return allowed.ok ? loaded : { ok: false, reason: "not_allowed", error: allowed.message };
}

/** Cancels the matching live sessions: voids their links, drops their cookies and closes a started one. */
const cancelSql = (now: Date, where: SQL) =>
  sql`UPDATE candidates SET cancelled_at = ${now.getTime()}, session_hash = NULL, token_expires_at = MIN(token_expires_at, ${now.getTime()}),
        status = CASE WHEN status = 'started' THEN 'completed' ELSE status END,
        completed_at = CASE WHEN status = 'started' THEN ${now.getTime()} ELSE completed_at END,
        ended_reason = CASE WHEN status = 'started' THEN 'cancelled' ELSE ended_reason END
      WHERE cancelled_at IS NULL AND deleted_at IS NULL AND ${where}`;

const reopenApplicationSql = (appId: string, guard: SQL) => sql`UPDATE applications SET status = 'active', closed_at = NULL WHERE id = ${appId} AND status IN ('rejected','shortlisted') AND ${guard}`;

/** Date.now(), strictly increasing within the process, so two decisions never share a decision_at. */
let lastStamp = 0;
const uniqueNow = (): Date => {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return new Date(lastStamp);
};

async function cancelCalendars(db: Db, appId: string, cancelledAt: number, actor: string, opts: { quiet?: boolean; realId: true }) {
  const cancelled = await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.applicationId, appId), sql`${candidates.cancelledAt} = ${cancelledAt}`));
  for (const c of cancelled) await cancelInvitations(db, c.id, actor, opts).catch(() => undefined);
}

/** Runs one recruiter decision. Returns a refusal when the machine or a compare-and-set says no; never throws for a lost race. */
export async function decide(db: Db, candidateId: string, event: DecideEvent, actor: string, opts: DecideOpts = {}): Promise<DecideResult> {
  const loaded = await loadForDecider(db, candidateId, actor, opts.userId);
  if ("ok" in loaded) return loaded;
  const { row } = loaded;
  const { state: current, ctx } = contextFor(loaded, opts);
  const replace = !!opts.replace && ctx.singleStage && !!row.decision && event !== "recruiter_clear_decision";
  if (ctx.singleStage && row.status !== "completed" && event !== "recruiter_clear_decision") return refuse("wrong_state");
  const result = transition(replace ? "completed" : current, event, replace ? { ...ctx, applicationRejected: false } : ctx);
  if ("refused" in result) return refuse(result.reason);

  const now = uniqueNow();
  const t = now.getTime();
  const target = TARGET[event];
  const effects = new Set(result.effects);
  const appId = row.applicationId;
  const expected = row.decision;
  const mine = target === null
    ? sql`EXISTS (SELECT 1 FROM candidates d WHERE d.id = ${row.id} AND d.decision IS NULL AND d.deleted_at IS NULL)`
    : sql`EXISTS (SELECT 1 FROM candidates d WHERE d.id = ${row.id} AND d.decision = ${target} AND d.decision_at = ${t} AND d.decision_by = ${actor})`;

  const statements: Statement[] = [];
  const casWhere = and(
    eq(candidates.id, row.id),
    expected === null ? isNull(candidates.decision) : eq(candidates.decision, expected),
    isNull(candidates.cancelledAt),
    isNull(candidates.deletedAt),
    eq(candidates.status, row.status),
    appId && !effects.has("clear_decision") && !replace ? applicationActive : undefined,
    appId && replace ? sql`EXISTS (SELECT 1 FROM applications a WHERE a.id = ${appId} AND a.deleted_at IS NULL AND a.status IN ('active','rejected','shortlisted'))` : undefined,
    event === "recruiter_hold" && expected === "proceed" && appId
      ? sql`NOT EXISTS (SELECT 1 FROM candidates n WHERE n.application_id = ${appId} AND n.stage_index = ${row.stageIndex + 1} AND n.cancelled_at IS NULL AND (n.status <> 'invited' OR n.token_consumed_at IS NOT NULL))`
      : undefined,
  );
  if (effects.has("set_decision")) {
    statements.push(db.update(candidates).set({ decision: target, decisionAt: now, decisionBy: actor }).where(casWhere));
  } else if (effects.has("clear_decision")) {
    if (appId) statements.push(db.run(reopenApplicationSql(appId, sql`EXISTS (SELECT 1 FROM candidates d WHERE d.id = ${row.id} AND d.decision IS ${expected})`)));
    statements.push(db.update(candidates).set({ decision: null, decisionAt: null, decisionBy: null }).where(casWhere));
  }

  if (appId) {
    if (replace) statements.push(db.run(reopenApplicationSql(appId, mine)));
    if (effects.has("application_rejected")) {
      statements.push(db.run(sql`UPDATE applications SET status = 'rejected', closed_at = ${t} WHERE id = ${appId} AND status = 'active' AND ${mine}`));
    }
    if (effects.has("application_shortlisted")) {
      statements.push(db.run(sql`UPDATE applications SET status = 'shortlisted', closed_at = ${t} WHERE id = ${appId} AND status = 'active' AND ${mine}`));
    }
    if (effects.has("cancel_other_sessions")) {
      statements.push(db.run(cancelSql(now, sql`application_id = ${appId} AND id <> ${row.id} AND (status IN ('invited','started')) AND decision IS NULL AND ${mine}`)));
    }
    if (effects.has("cancel_next_stage")) {
      statements.push(db.run(cancelSql(now, sql`application_id = ${appId} AND stage_index = ${row.stageIndex + 1} AND status = 'invited' AND token_consumed_at IS NULL AND ${mine}`)));
    }
    const next = effects.has("create_next_stage") ? nextStageInsert(db, loaded, now, actor, mine) : null;
    if (next) statements.push(next);
  }
  if (statements.length === 0) return refuse("wrong_state");

  try {
    await db.batch(statements as [Statement, ...Statement[]]);
  } catch {
    return refuse("changed");
  }

  const after = await loadCandidate(db, row.id);
  const landed = target === null ? after?.decision === null && expected !== null : after?.decision === target && after.decisionBy === actor && after.decisionAt?.getTime() === t;
  if (!landed) return refuse("changed");

  let nextCandidateId: string | undefined;
  if (appId && effects.has("create_next_stage")) {
    const [n] = await db.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.applicationId, appId), eq(candidates.stageIndex, row.stageIndex + 1), isNull(candidates.cancelledAt)));
    nextCandidateId = n?.id;
  }

  if (appId && (effects.has("cancel_calendar") || effects.has("void_links"))) await cancelCalendars(db, appId, t, actor, { quiet: false, realId: true });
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
  const expires = t + inviteTtlDays() * DAY_MS;
  const throwaway = hashToken(generateToken());
  const id = newId();
  const lastCancelled = (column: "open_at" | "close_at") =>
    sql`(SELECT x.${sql.raw(column)} FROM candidates x WHERE x.application_id = c.application_id AND x.stage_index = ${idx} AND x.cancelled_at IS NOT NULL ORDER BY x.cancelled_at DESC LIMIT 1)`;
  return db.run(sql`
    INSERT INTO candidates (id, job_id, name, email, token_hash, token_expires_at, status, kind, meeting_provider, time_factor, created_at,
                            application_id, stage_index, stage_id, open_at, close_at, unlocked_at, unlocked_by, purge_after)
    SELECT ${id}, c.job_id, c.name, c.email, ${throwaway},
           MAX(${expires}, COALESCE(${lastCancelled("close_at")}, 0) + ${TOKEN_GRACE_MS}),
           'invited', ${def.kind}, ${def.kind === "meeting" ? (def.provider ?? null) : null}, c.time_factor, ${t},
           c.application_id, ${idx}, ${def.id},
           ${lastCancelled("open_at")},
           ${lastCancelled("close_at")},
           ${gated ? t : null}, ${gated ? actor : null}, c.purge_after
    FROM candidates c
    WHERE c.id = ${row.id}
      AND ${mine}
      AND NOT EXISTS (SELECT 1 FROM candidates n WHERE n.application_id = c.application_id AND n.stage_index = ${idx} AND n.cancelled_at IS NULL)
      AND EXISTS (SELECT 1 FROM applications a WHERE a.id = c.application_id AND a.status = 'active' AND a.deleted_at IS NULL)`);
}

/** Closes an application without a decision. The sole writer of status 'closed'. */
export async function closeApplication(db: Db, candidateId: string, actor: string, opts: { userId?: string | null } = {}): Promise<DecideResult> {
  const loaded = await loadForDecider(db, candidateId, actor, opts.userId);
  if ("ok" in loaded) return loaded;
  const { row } = loaded;
  const { state, ctx } = contextFor(loaded, {});
  const result = transition(state, "recruiter_close_application", ctx);
  if ("refused" in result) return refuse(result.reason);
  if (!row.applicationId) return refuse("multi_stage_only");
  const now = new Date();
  const t = now.getTime();
  const appId = row.applicationId;
  const active = sql`EXISTS (SELECT 1 FROM applications a WHERE a.id = ${appId} AND a.status = 'active' AND a.deleted_at IS NULL)`;
  await db.batch([
    db.run(cancelSql(now, sql`application_id = ${appId} AND status IN ('invited','started') AND decision IS NULL AND ${active}`)),
    db.run(sql`UPDATE applications SET status = 'closed', closed_at = ${t} WHERE id = ${appId} AND status = 'active'`),
  ]);
  const [a] = await db.select({ status: applications.status }).from(applications).where(eq(applications.id, appId));
  if (a?.status !== "closed") return refuse("changed");
  await cancelCalendars(db, appId, t, actor, { realId: true });
  await recomputeRetention(db, appId, now).catch(() => undefined);
  await audit(db, { actor, action: "decision_set", candidateId: row.id, jobId: row.jobId, detail: "application closed without decision" }).catch(() => undefined);
  return { ok: true, state: result.next };
}
