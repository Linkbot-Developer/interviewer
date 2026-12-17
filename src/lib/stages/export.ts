import { and, asc, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, auditLog, candidates, integrityEvents, jobs, reports, turns, type Candidate, type Job } from "@/lib/db/schema";
import { summarizeIntegrity } from "@/lib/integrity";
import { isBlindSecondRater, loadRatings, stageBlindness } from "@/lib/review/ledger";
import { getReviewView } from "@/lib/review/view";
import type { Viewer } from "@/lib/review/visibility";
import { hasStages } from "./guide";

// The data copy of one session, and the stage part of a multi-stage application's copy. A multi-stage application is one
// person's data in several sessions, so the copy carries every stage, cancelled ones that still hold data included, each with
// the same sections as the main packet and under the same blindness as the review pages: a stage this viewer may not open yet
// is a stub, nothing about stages after a blind one appears, and a blind stage loses its decision, note and other raters.

// How an answer reached the transcript, in words a candidate or recruiter can read. "device" must never read as server-checked.
const HOW_CAPTURED = {
  voice: "server transcript",
  device: "transcribed on the candidate's device, not checked by the server",
  text: "typed by the candidate",
} as const;

const iso = (d: Date | null) => d?.toISOString() ?? null;

/**
 * Everything held about one session, as the sections of the data copy. AI numbers and ratings go through the review rule (this
 * person's own ratings only); a decision's rater list, the note and the activity trail are withheld from a blind second rater.
 */
export async function sessionPacket(db: Db, viewer: Viewer, candidate: Candidate, job: Job | undefined, opts: { blind?: boolean } = {}) {
  const id = candidate.id;
  const [history, flags, [report], trail] = await Promise.all([
    db.select().from(turns).where(eq(turns.candidateId, id)).orderBy(asc(turns.seq)),
    db.select().from(integrityEvents).where(eq(integrityEvents.candidateId, id)).orderBy(asc(integrityEvents.tMs)),
    db.select().from(reports).where(eq(reports.candidateId, id)),
    db.select().from(auditLog).where(eq(auditLog.candidateId, id)).orderBy(asc(auditLog.createdAt)),
  ]);
  const view = await getReviewView(db, id, viewer);
  const ledger = await loadRatings(db, id);
  const hasLedger = ledger.length > 0;
  // Once a decision is recorded, blindness no longer protects anything and the candidate's right of access
  // covers the AI's assessment and every rating about them: both go in the copy.
  // While a blind second rating is pending, this person (who did not rate it first) gets nothing of the decision, the
  // note, other raters or the activity trail: they are what a second rating must not be anchored on.
  const blind = opts.blind === true || (await isBlindSecondRater(db, candidate, viewer));
  const decided = candidate.decision !== null && !blind;
  const ownScores = Object.fromEntries((view?.myRatings ?? []).filter((r) => r.score !== null).map((r) => [r.competencyId, r.score]));
  return {
    candidate: { name: candidate.name, email: candidate.email },
    job: job ? { title: job.title, seniority: job.seniority, language: job.language } : null,
    sessionSignalsSummary: summarizeIntegrity(flags),
    interview: {
      status: candidate.status,
      mode: candidate.mode,
      consentAt: iso(candidate.consentAt),
      noticeVersion: candidate.noticeVersion,
      startedAt: iso(candidate.startedAt),
      completedAt: iso(candidate.completedAt),
      endedReason: candidate.endedReason,
      scheduledDeletion: iso(candidate.purgeAfter),
      // Whether the candidate agreed to a recorded interview. The recording itself is a separate download (MP4).
      recorded: candidate.recording === "on",
    },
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
      // Your own ratings. Ratings from before the ratings ledger existed are shown while the ledger has no row for this candidate.
      reviewerScores: hasLedger || blind ? ownScores : (candidate.reviewerScores ?? null),
      // After a decision: every rater's ratings, whoever gave them, in the order they were saved.
      ...(decided ? { allRatings: ledger.map((r) => ({ raterEmail: r.raterEmail, role: r.role, competencyId: r.competencyId, score: r.score, at: iso(r.createdAt) })) } : {}),
      note: blind ? null : candidate.note,
    },
    // Older rating entries carried the score in their detail; another reviewer's score must not leak through here.
    activity: blind ? [] : trail.map((a) => ({ at: iso(a.createdAt), actor: a.actor, action: a.action, detail: a.action === "reviewer_score_set" ? null : a.detail })),
  };
}

type Section = Awaited<ReturnType<typeof sessionPacket>>;
export type StageEntry = { stage: number; title: string; kind: string; current: boolean } & (
  | { withheld: string }
  | ({ seeAbove?: true; cancelled?: true; recruiterGapPicks: string[] } & Partial<Omit<Section, "candidate" | "job">>)
);
export type StagesPacket = { application: { mode: string; status: string | null; stages: StageEntry[] } } | null;

const WITHHELD = "Not shown yet: this stage is hidden from you until your own rating of the stage you are reviewing is done.";

/** The per-stage part of the copy, or null for a combined, single-stage or legacy session (whose copy has none). */
export async function stagesPacket(db: Db, candidate: Candidate, viewer: Viewer): Promise<StagesPacket> {
  if (!candidate.applicationId) return null;
  const [app] = await db.select().from(applications).where(and(eq(applications.id, candidate.applicationId), isNull(applications.deletedAt)));
  if (!app || !hasStages(app)) return null;
  // Every session of the application that still exists, cancelled ones included: a stage that was started and then cancelled
  // still holds its transcript until erasure, and the person is entitled to it.
  const sessions = await db
    .select()
    .from(candidates)
    .where(and(eq(candidates.applicationId, app.id), isNull(candidates.deletedAt)))
    .orderBy(asc(candidates.stageIndex), asc(candidates.createdAt));
  const blind = await stageBlindness(db, app.id, viewer);
  // A cancelled session has no place in the blindness rule of its own: it is as hidden as the live session of its stage.
  const hiddenStages = new Set(sessions.filter((s) => blind.hiddenSessionIds.has(s.id)).map((s) => s.stageIndex));
  const blindStages = new Set(sessions.filter((s) => blind.blindSessionIds.has(s.id)).map((s) => s.stageIndex));
  const [job] = await db.select().from(jobs).where(eq(jobs.id, candidate.jobId));
  const entries: StageEntry[] = [];
  for (const s of sessions) {
    if (blind.hideAfterStageIndex !== null && s.stageIndex > blind.hideAfterStageIndex) continue; // does not exist, as far as this viewer knows
    const def = app.stages[s.stageIndex];
    const base = {
      stage: s.stageIndex + 1,
      title: def?.title ?? `Stage ${s.stageIndex + 1}`,
      kind: def?.kind ?? s.kind,
      current: s.id === candidate.id,
      ...(s.cancelledAt ? { cancelled: true as const } : {}),
      recruiterGapPicks: [...(def?.gaps ?? [])],
    };
    const isCurrent = s.id === candidate.id;
    const hidden = blind.hiddenSessionIds.has(s.id) || (s.cancelledAt !== null && hiddenStages.has(s.stageIndex));
    if (hidden && !isCurrent) {
      // A stub carries no recruiter-written content beyond the stage's own title: no gap picks, no cancelled flag.
      entries.push({ stage: base.stage, title: base.title, kind: base.kind, current: false, withheld: WITHHELD });
      continue;
    }
    if (isCurrent) {
      // The current session's full sections are the top level of the file; here only where it sits and what it consented to.
      const { interview } = await sessionPacket(db, viewer, s, job);
      entries.push({ ...base, seeAbove: true, interview });
      continue;
    }
    const { candidate: _c, job: _j, ...sections } = await sessionPacket(db, viewer, s, job, { blind: blindStages.has(s.stageIndex) });
    entries.push({ ...base, ...sections });
  }
  return { application: { mode: app.mode, status: blind.hideApplicationOutcome ? null : app.status, stages: entries } };
}
