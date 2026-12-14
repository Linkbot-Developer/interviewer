import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, candidates, ratings, type Candidate } from "@/lib/db/schema";
import type { Viewer } from "@/lib/review/visibility";
import { effectiveState } from "./state";
import { STALLED_DAYS, type ApplicationView, type NextAction, type PipelineRow, type PipelineStage, type StageContext, type StageDef, type WaitingOn } from "./types";

// Loaders the UI calls. Signatures are final (ui-interface.md); bodies are filled in by later steps of b1.

/** A finished stage nobody has decided on for this many days shows as stalled. */
export { STALLED_DAYS };
const DAY = 86_400_000;

type App = typeof applications.$inferSelect;

/**
 * Blind second rating (design-v2 D8): while a second rating is requested on a session, a viewer who is neither its decider
 * nor a rater who already rated it sees nothing about that session's outcome, and nothing about the stages after it.
 */
function blindFor(row: Candidate, viewer: Viewer, rated: Set<string>): boolean {
  if (row.secondRating !== "requested") return false;
  if (row.decisionBy && row.decisionBy.toLowerCase() === viewer.email.toLowerCase()) return false;
  return !rated.has(row.id);
}

/** Builds the stage list of one application. No AI band, score or report content is read here: states, dates and decisions only. */
function stagesOf(app: App, rows: Candidate[], viewer: Viewer, rated: Set<string>, now: Date) {
  const plan = app.stages ?? null;
  const count = Math.max(plan?.length ?? 1, ...rows.map((r) => r.stageIndex + 1));
  const live = new Map<number, Candidate>();
  const dead = new Map<number, Candidate>();
  for (const r of rows) {
    if (r.deletedAt) continue;
    if (!r.cancelledAt) live.set(r.stageIndex, r);
    else if (!dead.has(r.stageIndex) || r.cancelledAt > dead.get(r.stageIndex)!.cancelledAt!) dead.set(r.stageIndex, r);
  }
  const stages: (PipelineStage & { isFinal: boolean })[] = [];
  let hidden = false;
  for (let i = 0; i < count; i++) {
    const row = live.get(i) ?? dead.get(i);
    const def = plan?.[i];
    if (hidden) break;
    const pred = i === 0 ? null : live.get(i - 1);
    const predProceeded = i === 0 || pred?.decision === "proceed";
    const base = { n: i + 1, title: def?.title ?? `Stage ${i + 1}`, kind: (row?.kind ?? def?.kind ?? "ai") as PipelineStage["kind"], isFinal: i === count - 1 };
    if (!row) {
      stages.push({ ...base, state: "planned", linkState: "none" });
      continue;
    }
    const blind = blindFor(row, viewer, rated);
    const state = effectiveState(row, app, predProceeded, now);
    const ended = app.status !== "active";
    const linkState: PipelineStage["linkState"] =
      row.cancelledAt || (ended && row.status === "invited") ? (row.status === "invited" ? "voided" : "none")
      : row.status !== "invited" ? "none"
      : !row.linkIssuedAt ? (state === "open" ? "unsent" : "none")
      : row.tokenExpiresAt.getTime() <= now.getTime() ? "expired"
      : state === "planned" ? "waiting_window"
      : "sent";
    const stalled = row.status === "completed" && !row.decision && !row.cancelledAt && row.completedAt ? Math.floor((now.getTime() - row.completedAt.getTime()) / DAY) : 0;
    stages.push({
      ...base,
      state: blind ? (row.status === "completed" ? "completed" : state === "advanced" || state === "held" || state === "rejected" || state === "shortlisted" ? "completed" : state) : state,
      ...(row.openAt && row.closeAt ? { dateWindow: { openAt: row.openAt.getTime(), closeAt: row.closeAt.getTime() } } : {}),
      ...(row.decision && !blind ? { decision: row.decision } : {}),
      linkState,
      ...(stalled >= STALLED_DAYS ? { stalledDays: stalled } : {}),
      candidateId: row.id,
      ...(state === "missed" ? { canReschedule: true } : {}),
    });
    // Nothing is shown about the stages after a session the viewer is blind to.
    if (blind) hidden = true;
  }
  return { stages, blind: hidden };
}

function waitingAndNext(app: App, stages: ReturnType<typeof stagesOf>["stages"], rows: Candidate[], blind: boolean): { waitingOn: WaitingOn; waitingSince?: number; nextAction: NextAction } {
  if (blind || app.status !== "active") return { waitingOn: null, nextAction: null };
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const s of stages) {
    const row = s.candidateId ? byId.get(s.candidateId) : undefined;
    if (s.state === "started" || s.state === "open") return { waitingOn: "candidate", waitingSince: row?.openAt?.getTime() ?? row?.createdAt.getTime(), nextAction: s.linkState === "unsent" ? "send_link" : null };
    if (s.state === "planned" && s.dateWindow) return { waitingOn: "scheduled", waitingSince: s.dateWindow.openAt, nextAction: null };
    if (s.state === "completed" || s.state === "held") return { waitingOn: "recruiter", waitingSince: row?.completedAt?.getTime(), nextAction: s.state === "held" ? "advance" : "review" };
    if (s.state === "missed") return { waitingOn: "recruiter", waitingSince: row?.closeAt?.getTime(), nextAction: "reschedule" };
  }
  return { waitingOn: null, nextAction: null };
}

async function ratedBy(db: Db, rows: Candidate[], viewer: Viewer): Promise<Set<string>> {
  const ids = rows.filter((r) => r.secondRating === "requested").map((r) => r.id);
  if (ids.length === 0) return new Set();
  const mine = await db.select({ candidateId: ratings.candidateId }).from(ratings).where(and(inArray(ratings.candidateId, ids), sql`lower(${ratings.raterEmail}) = ${viewer.email.toLowerCase()}`));
  return new Set(mine.map((m) => m.candidateId));
}

/** The pipeline of one job, one row per application. Erased applications do not appear. */
export async function getPipeline(db: Db, jobId: string, viewer: Viewer): Promise<PipelineRow[]> {
  const apps = await db.select().from(applications).where(and(eq(applications.jobId, jobId), isNull(applications.deletedAt))).orderBy(asc(applications.createdAt));
  if (apps.length === 0) return [];
  const all = await db.select().from(candidates).where(and(eq(candidates.jobId, jobId), isNotNull(candidates.applicationId)));
  const rated = await ratedBy(db, all, viewer);
  const now = new Date();
  const out: PipelineRow[] = [];
  for (const app of apps) {
    const rows = all.filter((r) => r.applicationId === app.id);
    const first = rows.filter((r) => !r.deletedAt).sort((a, b) => a.stageIndex - b.stageIndex || a.createdAt.getTime() - b.createdAt.getTime())[0];
    if (!first) continue;
    const { stages, blind } = stagesOf(app, rows, viewer, rated, now);
    const w = waitingAndNext(app, stages, rows, blind);
    out.push({ applicationId: app.id, name: first.name, email: first.email, status: blind ? "active" : app.status, stages: stages.map(({ isFinal: _f, ...s }) => s), ...w });
  }
  return out;
}

/** One application with its stages in order, or null when it does not exist (or was erased). */
/** Distinct meeting providers across an application's meeting stages (one unknown platform for a meeting stage with none); 0 for none. */
export function countMeetingPlatforms(plan: StageDef[] | null, rows: Pick<Candidate, "kind" | "meetingProvider">[]): number {
  const providers = plan ? plan.filter((s) => s.kind === "meeting").map((s) => s.provider) : rows.filter((c) => c.kind === "meeting").map((c) => c.meetingProvider);
  return new Set(providers.map((p) => p ?? "unknown")).size;
}

export async function getApplicationView(db: Db, applicationId: string, viewer: Viewer): Promise<ApplicationView | null> {
  const [app] = await db.select().from(applications).where(and(eq(applications.id, applicationId), isNull(applications.deletedAt)));
  if (!app) return null;
  const rows = await db.select().from(candidates).where(eq(candidates.applicationId, app.id));
  const first = rows.filter((r) => !r.deletedAt).sort((a, b) => a.stageIndex - b.stageIndex)[0];
  if (!first) return null;
  const rated = await ratedBy(db, rows, viewer);
  const { stages, blind } = stagesOf(app, rows, viewer, rated, new Date());
  const w = waitingAndNext(app, stages, rows, blind);
  return {
    applicationId: app.id,
    jobId: app.jobId,
    name: first.name,
    mode: app.mode,
    status: blind ? "active" : app.status,
    stages: stages.filter((s): s is typeof s & { candidateId: string } => !!s.candidateId),
    stageCount: stages.length,
    planned: stages.filter((s) => !s.candidateId).map((s) => ({ n: s.n, title: s.title, kind: s.kind })),
    nextAction: w.nextAction,
    // A plan-level fact, withheld from a viewer who is blind on a stage (they may not learn what comes after it).
    ...(blind ? {} : { meetingPlatformCount: countMeetingPlatforms(app.stages, rows.filter((r) => !r.deletedAt)) }),
  };
}

/** The agency's time zone, shown beside the candidate's own. */
const agencyTimeZone = () => process.env.AGENCY_TIMEZONE?.trim() || "UTC";

/**
 * What a candidate's stage link needs. Undefined for combined and single-stage applications and for a link that does not
 * resolve to a live row, so those pages render exactly as before. The view is computed from the same rules as the link predicate.
 */
export async function loadStageContext(db: Db, candidate: Pick<Candidate, "id">, now = new Date()): Promise<StageContext | undefined> {
  const [row] = await db.select().from(candidates).where(eq(candidates.id, candidate.id));
  if (!row?.applicationId) return undefined;
  const [app] = await db.select().from(applications).where(eq(applications.id, row.applicationId));
  if (!app) return undefined;
  const all = await db.select().from(candidates).where(eq(candidates.applicationId, app.id)).orderBy(asc(candidates.stageIndex));
  const plan = app.stages;
  const stageM = plan?.length ?? new Set(all.map((c) => c.stageIndex)).size;
  if (stageM <= 1) return undefined;
  const def = plan?.[row.stageIndex];
  const hasMeetingStage = plan ? plan.some((s) => s.kind === "meeting") : all.some((c) => c.kind === "meeting");
  const meetingPlatformCount = countMeetingPlatforms(plan, all);
  const meetingConsent: StageContext["meetingConsent"] | undefined =
    row.kind !== "meeting" ? undefined : row.consentWithdrawnAt ? "withdrawn" : row.consentDeclinedAt ? "declined" : row.consentAt ? "agreed" : "pending";
  const base = { stageN: row.stageIndex + 1, stageM, title: def?.title ?? `Stage ${row.stageIndex + 1}`, agencyTz: agencyTimeZone(), hasMeetingStage, meetingPlatformCount, ...(meetingConsent ? { meetingConsent } : {}) };
  // An erased multi-stage application: any of its links says so (an erased single-stage link stays 'not valid').
  if (row.deletedAt || app.deletedAt) return { ...base, view: "withdrawn", nextStepKind: "none" };

  const live = all.filter((c) => !c.cancelledAt && !c.deletedAt);
  const pred = row.stageIndex === 0 ? null : live.find((c) => c.stageIndex === row.stageIndex - 1);
  const predProceeded = row.stageIndex === 0 || pred?.decision === "proceed";
  const state = effectiveState(row, app, predProceeded, now);
  const windowStarted = !row.openAt || row.openAt.getTime() <= now.getTime();

  // A finished session shows the normal closing page even if the application ended afterwards (approved R5): the page never
  // tells a candidate how an application ended. A session that did not take place in an ended application is neutral 'cancelled'.
  const view: StageContext["view"] =
    row.status === "completed" ? "done"
    : state === "cancelled" || app.status !== "active" ? "cancelled"
    : state === "missed" ? "closed"
    : state === "planned" ? (!predProceeded && windowStarted ? "confirming" : "not_open_yet")
    : "open";

  let nextStepKind: StageContext["nextStepKind"] = "none";
  let nextStageStart: number | undefined;
  if (view === "done") {
    const next = live.find((c) => c.stageIndex === row.stageIndex + 1);
    if (app.mode === "scheduled" && next?.openAt) {
      nextStepKind = "next_planned";
      nextStageStart = next.openAt.getTime();
    } else nextStepKind = "contact_if_next";
  }
  const nextTitle = plan?.[row.stageIndex + 1]?.title;
  return {
    ...base,
    view,
    nextStepKind,
    ...(row.openAt ? { windowStart: row.openAt.getTime() } : {}),
    ...(row.closeAt ? { windowEnd: row.closeAt.getTime() } : {}),
    ...(nextStageStart !== undefined ? { nextStageStart } : {}),
    ...(row.kind === "meeting" && row.meetingAt ? { plannedStart: row.meetingAt.getTime() } : {}),
    ...(def?.lengthMin ? { lengthMin: def.lengthMin } : {}),
    // Only the closing page names the next stage.
    ...(nextTitle && view === "done" ? { nextStageTitle: nextTitle } : {}),
  };
}
