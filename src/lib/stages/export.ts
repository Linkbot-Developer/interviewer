import { and, asc, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { loadJob } from "@/lib/db/load";
import { applications, auditLog, candidates, integrityEvents, reports, turns, type Candidate, type Job } from "@/lib/db/schema";
import { summarizeIntegrity } from "@/lib/integrity";
import { isBlindSecondRater, loadRatings, stageBlindness } from "@/lib/review/ledger";
import { getReviewView } from "@/lib/review/view";
import type { Viewer } from "@/lib/review/visibility";
import { hasStages, stageTitle } from "./guide";

// The data copy of one session, and the per-stage part of a multi-stage application's copy, under the review pages' blindness.

const HOW_CAPTURED = {
  voice: "server transcript",
  device: "transcribed on the candidate's device, not checked by the server",
  text: "typed by the candidate",
} as const;

const iso = (d: Date | null) => d?.toISOString() ?? null;

function interviewSection(candidate: Candidate) {
  return {
    status: candidate.status,
    mode: candidate.mode,
    consentAt: iso(candidate.consentAt),
    noticeVersion: candidate.noticeVersion,
    startedAt: iso(candidate.startedAt),
    completedAt: iso(candidate.completedAt),
    endedReason: candidate.endedReason,
    scheduledDeletion: iso(candidate.purgeAfter),
    recorded: candidate.recording === "on",
  };
}

/**
 * Everything held about one session, as the sections of the data copy. A viewer sees only their own ratings until a decision
 * exists; a blind second rater gets no decision, note, other raters or activity trail.
 */
export async function sessionPacket(db: Db, viewer: Viewer, candidate: Candidate, job: Job | undefined, opts: { blind?: boolean } = {}) {
  const id = candidate.id;
  const [history, flags, [report], trail, view, ledger] = await Promise.all([
    db.select().from(turns).where(eq(turns.candidateId, id)).orderBy(asc(turns.seq)),
    db.select().from(integrityEvents).where(eq(integrityEvents.candidateId, id)).orderBy(asc(integrityEvents.tMs)),
    db.select().from(reports).where(eq(reports.candidateId, id)),
    db.select().from(auditLog).where(eq(auditLog.candidateId, id)).orderBy(asc(auditLog.createdAt)),
    getReviewView(db, id, viewer),
    loadRatings(db, id),
  ]);
  const blind = opts.blind === true || (await isBlindSecondRater(db, candidate, viewer));
  const decided = candidate.decision !== null && !blind;
  const ownScores = Object.fromEntries((view?.myRatings ?? []).filter((r) => r.score !== null).map((r) => [r.competencyId, r.score]));
  return {
    candidate: { name: candidate.name, email: candidate.email },
    job: job ? { title: job.title, seniority: job.seniority, language: job.language } : null,
    sessionSignalsSummary: summarizeIntegrity(flags),
    interview: interviewSection(candidate),
    transcript: history.map((t) => ({ turn: t.seq, speaker: t.role, secondsFromStart: Math.round(t.tMs / 1000), text: t.text, answeredBy: t.source ?? null, howCaptured: t.source ? HOW_CAPTURED[t.source] : null })),
    aiAssessment: !report
      ? null
      : view?.aiVisible || decided
        ? { producedBy: report.source, createdAt: iso(report.createdAt), ...report.report }
        : {
            producedBy: report.source,
            createdAt: iso(report.createdAt),
            withheld: "In Rate first mode the AI's scores, fit and narrative are shown once you have scored every competency yourself. The quotes below are from the candidate's own words.",
            heuristic: report.report.heuristic,
            evidence: (view?.competencies ?? []).map((c) => ({ competencyId: c.id, quotes: c.quotes })),
          },
    sessionSignals: flags.map((f) => ({ type: f.type, secondsFromStart: Math.round(f.tMs / 1000), detail: f.detail })),
    humanReview: {
      decision: blind ? null : candidate.decision,
      decidedBy: blind ? null : candidate.decisionBy,
      decidedAt: blind ? null : iso(candidate.decisionAt),
      ...(blind ? { withheld: "The decision, note and other reviewers' ratings are withheld from the second rater until the second rating is done." } : {}),
      reviewerScores: ledger.length > 0 || blind ? ownScores : (candidate.reviewerScores ?? null),
      ...(decided ? { allRatings: ledger.map((r) => ({ raterEmail: r.raterEmail, role: r.role, competencyId: r.competencyId, score: r.score, at: iso(r.createdAt) })) } : {}),
      note: blind ? null : candidate.note,
    },
    activity: blind ? [] : trail.map((a) => ({ at: iso(a.createdAt), actor: a.actor, action: a.action, detail: a.action === "reviewer_score_set" ? null : a.detail })),
  };
}

type Section = Awaited<ReturnType<typeof sessionPacket>>;
type StageEntry = { stage: number; title: string; kind: string; current: boolean } & (
  | { withheld: string }
  | ({ seeAbove?: true; cancelled?: true; recruiterGapPicks: string[] } & Partial<Omit<Section, "candidate" | "job">>)
);
type StagesPacket = { application: { mode: string; status: string | null; stages: StageEntry[] } } | null;

const WITHHELD = "Not shown yet: this stage is hidden from you until your own rating of the stage you are reviewing is done.";

/** The per-stage part of the copy: every session that still exists, cancelled ones included. Null for a plain session. */
export async function stagesPacket(db: Db, candidate: Candidate, viewer: Viewer): Promise<StagesPacket> {
  if (!candidate.applicationId) return null;
  const [app] = await db.select().from(applications).where(and(eq(applications.id, candidate.applicationId), isNull(applications.deletedAt)));
  if (!app || !hasStages(app)) return null;
  const sessions = await db
    .select()
    .from(candidates)
    .where(and(eq(candidates.applicationId, app.id), isNull(candidates.deletedAt)))
    .orderBy(asc(candidates.stageIndex), asc(candidates.createdAt));
  const blind = await stageBlindness(db, app.id, viewer);
  const hiddenStages = new Set(sessions.filter((s) => blind.hiddenSessionIds.has(s.id)).map((s) => s.stageIndex));
  const blindStages = new Set(sessions.filter((s) => blind.blindSessionIds.has(s.id)).map((s) => s.stageIndex));
  const job = await loadJob(db, candidate.jobId);
  const entries: StageEntry[] = [];
  for (const s of sessions) {
    if (blind.hideAfterStageIndex !== null && s.stageIndex > blind.hideAfterStageIndex) continue;
    const def = app.stages[s.stageIndex];
    const isCurrent = s.id === candidate.id;
    const head = { stage: s.stageIndex + 1, title: stageTitle(def, s.stageIndex), kind: def?.kind ?? s.kind, current: isCurrent };
    const hidden = blind.hiddenSessionIds.has(s.id) || (s.cancelledAt !== null && hiddenStages.has(s.stageIndex));
    if (hidden && !isCurrent) {
      entries.push({ ...head, withheld: WITHHELD });
      continue;
    }
    const base = { ...head, ...(s.cancelledAt ? { cancelled: true as const } : {}), recruiterGapPicks: [...(def?.gaps ?? [])] };
    if (isCurrent) {
      entries.push({ ...base, seeAbove: true, interview: interviewSection(s) });
      continue;
    }
    const { candidate: _c, job: _j, ...sections } = await sessionPacket(db, viewer, s, job, { blind: blindStages.has(s.stageIndex) });
    entries.push({ ...base, ...sections });
  }
  return { application: { mode: app.mode, status: blind.hideApplicationOutcome ? null : app.status, stages: entries } };
}
