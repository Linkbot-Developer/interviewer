import { and, asc, eq, isNull, lt } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, turns, type Candidate } from "@/lib/db/schema";
import { allCompetencies, isPlannedRound, questionPlan, type Guide } from "@/lib/guide/schema";
import type { InterviewState } from "@/lib/interview/state";
import { guideForStage, hasStages, stageOfSession } from "./guide";
import type { StageDef } from "./types";

// Continuity for a later AI stage (design-v2 D5, a1 section 2, a3 S10, approved wording L4).
// It is told ONLY (a) which competencies and core questions earlier stages really covered, and (b) the recruiter's gap picks.
// (a) comes from the server-owned interview state and per-round candidate turn counts, never from model text or candidate text.
// Nothing here reads a score, band, rating, decision, report, note or any transcript text: the queries below select
// round ids and roles only, and every string in the prompt is the guide's own text.

/** At most this many gap picks reach a prompt. */
export const MAX_GAP_PICKS = 5;

export type Continuity = {
  /** Competency ids whose round had at least one verified core question asked and answered. */
  competencyIds: string[];
  /** `<roundId>#<index of the question in the round>` for each verified core question. */
  questionIds: string[];
  /** The recruiter's picks, validated against the job's competency ids. */
  gapIds: string[];
};

type TurnRef = { roundId: string; role: "interviewer" | "candidate" };

/**
 * What one earlier session verifiably covered. `guide` is that session's stage guide, `state` its saved interview state.
 * A round counts as passed when the state moved beyond it; in the round the state stopped in, only the questions
 * its `seedIndex` says were asked or passed over count. Questions listed in `skipped` never count, and a round with no
 * candidate answer at all counts for nothing. Unscored rounds (candidate questions, wrap-up) carry no competency and are ignored.
 */
export function coverageOf(guide: Guide, state: Pick<InterviewState, "roundIndex" | "seedIndex" | "skipped"> | null, history: TurnRef[]): { competencyIds: string[]; questionIds: string[] } {
  const competencyIds: string[] = [];
  const questionIds: string[] = [];
  if (!state) return { competencyIds, questionIds };
  guide.rounds.forEach((round, i) => {
    if (!isPlannedRound(round)) return;
    const answered = history.some((t) => t.roundId === round.id && t.role === "candidate");
    if (!answered) return;
    const reached = i < state.roundIndex ? Infinity : i === state.roundIndex ? state.seedIndex : 0;
    const skipped = new Set((state.skipped ?? []).filter((s) => s.roundId === round.id).map((s) => s.question));
    const plan = questionPlan(round);
    let covered = 0;
    plan.forEach((q, k) => {
      if (!q.core || k >= reached || skipped.has(q.text)) return;
      covered += 1;
      questionIds.push(`${round.id}#${k}`);
    });
    if (covered > 0) for (const c of round.competencies) if (!competencyIds.includes(c.id)) competencyIds.push(c.id);
  });
  return { competencyIds, questionIds };
}

/** The recruiter's picks for this stage: only exact competency ids of the job's guide survive. Anything else (free text) is dropped. */
export function validGapPicks(picks: readonly string[] | undefined, jobGuide: Guide): string[] {
  const known = new Set(allCompetencies(jobGuide).map((c) => c.id));
  const out: string[] = [];
  for (const p of picks ?? []) if (typeof p === "string" && known.has(p) && !out.includes(p)) out.push(p);
  return out.slice(0, MAX_GAP_PICKS);
}

type App = { mode: "combined" | "scheduled" | "gated"; stages: StageDef[] | null } | null | undefined;

/** Coverage of every earlier live session of the application, plus this stage's gap picks. */
export async function buildContinuity(db: Db, candidate: Pick<Candidate, "id" | "applicationId" | "stageId" | "stageIndex">, app: App, jobGuide: Guide): Promise<Continuity> {
  const out: Continuity = { competencyIds: [], questionIds: [], gapIds: [] };
  if (!candidate.applicationId || !hasStages(app)) return out;
  const own = stageOfSession(app, candidate);
  out.gapIds = validGapPicks(own?.gaps, jobGuide);
  // Round ids and states only: no name, email, text, score or decision is selected.
  const earlier = await db
    .select({ id: candidates.id, stageIndex: candidates.stageIndex, stageId: candidates.stageId, state: candidates.state, kind: candidates.kind })
    .from(candidates)
    .where(and(eq(candidates.applicationId, candidate.applicationId), lt(candidates.stageIndex, candidate.stageIndex), isNull(candidates.cancelledAt), isNull(candidates.deletedAt)))
    .orderBy(asc(candidates.stageIndex));
  for (const s of earlier) {
    if (s.kind !== "ai" || !s.state) continue; // a meeting stage has no verified coverage
    const def = stageOfSession(app, s);
    if (!def) continue;
    const history = await db.select({ roundId: turns.roundId, role: turns.role }).from(turns).where(eq(turns.candidateId, s.id)).orderBy(asc(turns.seq));
    const cov = coverageOf(guideForStage(jobGuide, def), s.state, history);
    for (const id of cov.competencyIds) if (!out.competencyIds.includes(id)) out.competencyIds.push(id);
    for (const id of cov.questionIds) if (!out.questionIds.includes(id)) out.questionIds.push(id);
  }
  return out;
}

/**
 * The text a later AI stage's system prompt carries, or null when there is nothing to say. Built from the guide's own names and
 * question text by id. It says what was covered and what to probe, and says plainly that nothing else is known.
 */
export function renderContinuity(c: Continuity, jobGuide: Guide): string | null {
  const comps = new Map(allCompetencies(jobGuide).map((x) => [x.id, x.name]));
  const questions = new Map<string, string>();
  for (const r of jobGuide.rounds) questionPlan(r).forEach((q, k) => questions.set(`${r.id}#${k}`, q.text));
  const covered = c.competencyIds.map((id) => comps.get(id)).filter((x): x is string => Boolean(x));
  const asked = c.questionIds.map((id) => questions.get(id)).filter((x): x is string => Boolean(x));
  const gaps = c.gapIds.map((id) => comps.get(id)).filter((x): x is string => Boolean(x));
  if (covered.length === 0 && asked.length === 0 && gaps.length === 0) return null;
  const lines = ["Earlier stages of this application (topics only):"];
  if (covered.length) lines.push(`- Topics already covered, so do not cover them again: ${covered.join("; ")}.`);
  if (asked.length) lines.push(`- Planned questions already asked in earlier stages, so never repeat them:\n${asked.map((q) => `  - ${q}`).join("\n")}`);
  if (gaps.length) lines.push(`- Not yet evidenced, so probe where it fits this stage's plan: ${gaps.join("; ")}.`);
  lines.push("You know nothing else about earlier stages: no scores, ratings, decisions or what the candidate said. Never guess it and never ask the candidate to repeat it.");
  return lines.join("\n");
}

/** `buildContinuity` and `renderContinuity` in one call, for the engine. */
export async function continuityPrompt(db: Db, candidate: Pick<Candidate, "id" | "applicationId" | "stageId" | "stageIndex">, app: App, job: { guide: Guide }): Promise<string | null> {
  return renderContinuity(await buildContinuity(db, candidate, app, job.guide), job.guide);
}
