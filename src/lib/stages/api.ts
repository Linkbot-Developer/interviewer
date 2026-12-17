import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { loadCandidate } from "@/lib/db/load";
import { applications, candidates, ratings, type Candidate } from "@/lib/db/schema";
import type { Viewer } from "@/lib/review/visibility";
import { DAY_MS } from "@/lib/time-units";
import { stageTitle } from "./guide";
import { effectiveState } from "./state";
import { STALLED_DAYS, type ApplicationView, type NextAction, type PipelineRow, type PipelineStage, type StageContext, type StageDef, type StageState, type WaitingOn } from "./types";

export { STALLED_DAYS };

type App = typeof applications.$inferSelect;
type Stage = PipelineStage & { isFinal: boolean };

const DECIDED_STATES = new Set<StageState>(["advanced", "held", "rejected", "shortlisted"]);

/** Blind while a second rating is requested, unless the viewer decided the session or already rated it. */
function blindFor(row: Candidate, viewer: Viewer, rated: Set<string>): boolean {
  if (row.secondRating !== "requested") return false;
  if (row.decisionBy && row.decisionBy.toLowerCase() === viewer.email.toLowerCase()) return false;
  return !rated.has(row.id);
}

function linkStateOf(row: Candidate, state: StageState, ended: boolean, now: Date): PipelineStage["linkState"] {
  if (row.cancelledAt || (ended && row.status === "invited")) return row.status === "invited" ? "voided" : "none";
  if (row.status !== "invited") return "none";
  if (!row.linkIssuedAt) return state === "open" ? "unsent" : "none";
  if (row.tokenExpiresAt.getTime() <= now.getTime()) return "expired";
  return state === "planned" ? "waiting_window" : "sent";
}

const stalledDaysOf = (row: Candidate, now: Date): number =>
  row.status === "completed" && !row.decision && !row.cancelledAt && row.completedAt ? Math.floor((now.getTime() - row.completedAt.getTime()) / DAY_MS) : 0;

/** The stage list of one application, stopping after the first stage the viewer is blind to. States, dates and decisions only. */
function stagesOf(app: App, rows: Candidate[], viewer: Viewer, rated: Set<string>, now: Date): { stages: Stage[]; blind: boolean } {
  const plan = app.stages ?? null;
  const count = Math.max(plan?.length ?? 1, ...rows.map((r) => r.stageIndex + 1));
  const live = new Map<number, Candidate>();
  const dead = new Map<number, Candidate>();
  for (const r of rows) {
    if (r.deletedAt) continue;
    if (!r.cancelledAt) live.set(r.stageIndex, r);
    else if (!dead.has(r.stageIndex) || r.cancelledAt > dead.get(r.stageIndex)!.cancelledAt!) dead.set(r.stageIndex, r);
  }
  const ended = app.status !== "active";
  const stages: Stage[] = [];
  let hidden = false;
  for (let i = 0; i < count && !hidden; i++) {
    const row = live.get(i) ?? dead.get(i);
    const def = plan?.[i];
    const base = { n: i + 1, title: stageTitle(def, i), kind: (row?.kind ?? def?.kind ?? "ai") as PipelineStage["kind"], isFinal: i === count - 1 };
    if (!row) {
      stages.push({ ...base, state: "planned", linkState: "none" });
      continue;
    }
    const blind = blindFor(row, viewer, rated);
    const predProceeded = i === 0 || live.get(i - 1)?.decision === "proceed";
    const state = effectiveState(row, app, predProceeded, now);
    const stalled = stalledDaysOf(row, now);
    stages.push({
      ...base,
      state: blind && (row.status === "completed" || DECIDED_STATES.has(state)) ? "completed" : state,
      ...(row.openAt && row.closeAt ? { dateWindow: { openAt: row.openAt.getTime(), closeAt: row.closeAt.getTime() } } : {}),
      ...(row.decision && !blind ? { decision: row.decision } : {}),
      linkState: linkStateOf(row, state, ended, now),
      ...(stalled >= STALLED_DAYS ? { stalledDays: stalled } : {}),
      candidateId: row.id,
      ...(state === "missed" ? { canReschedule: true } : {}),
    });
    hidden = blind;
  }
  return { stages, blind: hidden };
}

function waitingAndNext(app: App, stages: Stage[], rows: Candidate[], blind: boolean): { waitingOn: WaitingOn; waitingSince?: number; nextAction: NextAction } {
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

function groupByApplication(rows: Candidate[]): Map<string, Candidate[]> {
  const out = new Map<string, Candidate[]>();
  for (const r of rows) {
    if (!r.applicationId) continue;
    const list = out.get(r.applicationId) ?? [];
    list.push(r);
    out.set(r.applicationId, list);
  }
  return out;
}

/** The pipeline of one job, one row per application. Erased applications do not appear. */
export async function getPipeline(db: Db, jobId: string, viewer: Viewer): Promise<PipelineRow[]> {
  const apps = await db.select().from(applications).where(and(eq(applications.jobId, jobId), isNull(applications.deletedAt))).orderBy(asc(applications.createdAt));
  if (apps.length === 0) return [];
  const all = await db.select().from(candidates).where(and(eq(candidates.jobId, jobId), isNotNull(candidates.applicationId)));
  const byApp = groupByApplication(all);
  const rated = await ratedBy(db, all, viewer);
  const now = new Date();
  const out: PipelineRow[] = [];
  for (const app of apps) {
    const rows = byApp.get(app.id) ?? [];
    const first = rows.filter((r) => !r.deletedAt).sort((a, b) => a.stageIndex - b.stageIndex || a.createdAt.getTime() - b.createdAt.getTime())[0];
    if (!first) continue;
    const { stages, blind } = stagesOf(app, rows, viewer, rated, now);
    const w = waitingAndNext(app, stages, rows, blind);
    out.push({ applicationId: app.id, name: first.name, email: first.email, status: blind ? "active" : app.status, stages: stages.map(({ isFinal: _f, ...s }) => s), ...w });
  }
  return out;
}

/** Distinct meeting providers across the meeting stages, a stage with none counting as one unknown provider. */
function countMeetingPlatforms(plan: StageDef[] | null, rows: Pick<Candidate, "kind" | "meetingProvider">[]): number {
  const providers = plan ? plan.filter((s) => s.kind === "meeting").map((s) => s.provider) : rows.filter((c) => c.kind === "meeting").map((c) => c.meetingProvider);
  return new Set(providers.map((p) => p ?? "unknown")).size;
}

/** One application with its stages in order, or null when it does not exist or was erased. */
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
    stages: stages.filter((s): s is Stage & { candidateId: string } => !!s.candidateId),
    stageCount: stages.length,
    planned: stages.filter((s) => !s.candidateId).map((s) => ({ n: s.n, title: s.title, kind: s.kind })),
    nextAction: w.nextAction,
    ...(blind ? {} : { meetingPlatformCount: countMeetingPlatforms(app.stages, rows.filter((r) => !r.deletedAt)) }),
  };
}

function meetingConsentOf(row: Candidate): StageContext["meetingConsent"] | undefined {
  if (row.kind !== "meeting") return undefined;
  if (row.consentWithdrawnAt) return "withdrawn";
  if (row.consentDeclinedAt) return "declined";
  return row.consentAt ? "agreed" : "pending";
}

/** What a candidate's stage link page needs. Undefined for a plain session or a link that resolves to no row. */
export async function loadStageContext(db: Db, candidate: Pick<Candidate, "id">, now = new Date()): Promise<StageContext | undefined> {
  const row = await loadCandidate(db, candidate.id);
  if (!row?.applicationId) return undefined;
  const [app] = await db.select().from(applications).where(eq(applications.id, row.applicationId));
  if (!app) return undefined;
  const all = await db.select().from(candidates).where(eq(candidates.applicationId, app.id)).orderBy(asc(candidates.stageIndex));
  const plan = app.stages;
  const stageM = plan?.length ?? new Set(all.map((c) => c.stageIndex)).size;
  if (stageM <= 1) return undefined;
  const def = plan?.[row.stageIndex];
  const meetingConsent = meetingConsentOf(row);
  const base = {
    stageN: row.stageIndex + 1,
    stageM,
    title: stageTitle(def, row.stageIndex),
    agencyTz: process.env.AGENCY_TIMEZONE?.trim() || "UTC",
    hasMeetingStage: plan ? plan.some((s) => s.kind === "meeting") : all.some((c) => c.kind === "meeting"),
    meetingPlatformCount: countMeetingPlatforms(plan, all),
    ...(meetingConsent ? { meetingConsent } : {}),
  };
  if (row.deletedAt || app.deletedAt) return { ...base, view: "withdrawn", nextStepKind: "none" };

  const live = all.filter((c) => !c.cancelledAt && !c.deletedAt);
  const predProceeded = row.stageIndex === 0 || live.find((c) => c.stageIndex === row.stageIndex - 1)?.decision === "proceed";
  const state = effectiveState(row, app, predProceeded, now);
  const windowStarted = !row.openAt || row.openAt.getTime() <= now.getTime();
  const view: StageContext["view"] =
    row.status === "completed" ? "done"
    : state === "cancelled" || app.status !== "active" ? "cancelled"
    : state === "missed" ? "closed"
    : state === "planned" ? (!predProceeded && windowStarted ? "confirming" : "not_open_yet")
    : "open";

  const next = view === "done" ? live.find((c) => c.stageIndex === row.stageIndex + 1) : undefined;
  const nextStageStart = app.mode === "scheduled" ? next?.openAt?.getTime() : undefined;
  const nextStepKind: StageContext["nextStepKind"] = view !== "done" ? "none" : nextStageStart !== undefined ? "next_planned" : "contact_if_next";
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
    ...(nextTitle && view === "done" ? { nextStageTitle: nextTitle } : {}),
  };
}
