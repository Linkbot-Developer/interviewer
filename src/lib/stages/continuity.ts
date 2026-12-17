import { and, asc, eq, inArray, isNull, lt } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, turns, type Candidate } from "@/lib/db/schema";
import { allCompetencies, isPlannedRound, questionPlan, type Guide } from "@/lib/guide/schema";
import type { InterviewState } from "@/lib/interview/state";
import { guideForStage, hasStages, stageOfSession, type PlanApp } from "./guide";

// What a later AI stage is told about earlier stages: the competencies and core questions they verifiably covered, and the
// recruiter's gap picks. Built from interview state, round ids and the guide's own text only.

const MAX_GAP_PICKS = 5;

export type Continuity = {
  competencyIds: string[];
  /** `<roundId>#<index of the question in the round>` for each verified core question. */
  questionIds: string[];
  gapIds: string[];
};

type TurnRef = { roundId: string; role: "interviewer" | "candidate" };
type SessionRow = Pick<Candidate, "id" | "applicationId" | "stageId" | "stageIndex">;

/**
 * What one earlier session verifiably covered. In a planned round the candidate answered, a core question counts when the state
 * moved past its round, or reached it in the round the state stopped in, and it was not skipped.
 */
export function coverageOf(guide: Guide, state: Pick<InterviewState, "roundIndex" | "seedIndex" | "skipped"> | null, history: TurnRef[]): { competencyIds: string[]; questionIds: string[] } {
  const competencyIds = new Set<string>();
  const questionIds: string[] = [];
  if (!state) return { competencyIds: [], questionIds };
  const answered = new Set(history.filter((t) => t.role === "candidate").map((t) => t.roundId));
  guide.rounds.forEach((round, i) => {
    if (!isPlannedRound(round) || !answered.has(round.id)) return;
    const reached = i < state.roundIndex ? Infinity : i === state.roundIndex ? state.seedIndex : 0;
    const skipped = new Set((state.skipped ?? []).filter((s) => s.roundId === round.id).map((s) => s.question));
    const covered = questionPlan(round).flatMap((q, k) => (q.core && k < reached && !skipped.has(q.text) ? [`${round.id}#${k}`] : []));
    if (covered.length === 0) return;
    questionIds.push(...covered);
    for (const c of round.competencies) competencyIds.add(c.id);
  });
  return { competencyIds: [...competencyIds], questionIds };
}

/** The recruiter's picks that are exact competency ids of the job's guide, deduplicated, at most MAX_GAP_PICKS. */
export function validGapPicks(picks: readonly string[] | undefined, jobGuide: Guide): string[] {
  const known = new Set(allCompetencies(jobGuide).map((c) => c.id));
  return [...new Set((picks ?? []).filter((p) => typeof p === "string" && known.has(p)))].slice(0, MAX_GAP_PICKS);
}

async function turnsBySession(db: Db, ids: string[]): Promise<Map<string, TurnRef[]>> {
  const out = new Map<string, TurnRef[]>();
  if (ids.length === 0) return out;
  const rows = await db.select({ candidateId: turns.candidateId, roundId: turns.roundId, role: turns.role }).from(turns).where(inArray(turns.candidateId, ids)).orderBy(asc(turns.seq));
  for (const r of rows) {
    const list = out.get(r.candidateId) ?? [];
    list.push(r);
    out.set(r.candidateId, list);
  }
  return out;
}

/** Coverage of every earlier live AI session of the application, plus this stage's gap picks. */
export async function buildContinuity(db: Db, candidate: SessionRow, app: PlanApp, jobGuide: Guide): Promise<Continuity> {
  if (!candidate.applicationId || !hasStages(app)) return { competencyIds: [], questionIds: [], gapIds: [] };
  const gapIds = validGapPicks(stageOfSession(app, candidate)?.gaps, jobGuide);
  const earlier = await db
    .select({ id: candidates.id, stageIndex: candidates.stageIndex, stageId: candidates.stageId, state: candidates.state, kind: candidates.kind })
    .from(candidates)
    .where(and(eq(candidates.applicationId, candidate.applicationId), lt(candidates.stageIndex, candidate.stageIndex), isNull(candidates.cancelledAt), isNull(candidates.deletedAt)))
    .orderBy(asc(candidates.stageIndex));
  const sessions = earlier.flatMap((s) => {
    const def = s.kind === "ai" && s.state ? stageOfSession(app, s) : null;
    return def ? [{ id: s.id, state: s.state, guide: guideForStage(jobGuide, def) }] : [];
  });
  const history = await turnsBySession(db, sessions.map((s) => s.id));
  const competencyIds = new Set<string>();
  const questionIds = new Set<string>();
  for (const s of sessions) {
    const cov = coverageOf(s.guide, s.state, history.get(s.id) ?? []);
    for (const id of cov.competencyIds) competencyIds.add(id);
    for (const id of cov.questionIds) questionIds.add(id);
  }
  return { competencyIds: [...competencyIds], questionIds: [...questionIds], gapIds };
}

const namesOf = (ids: string[], names: Map<string, string>): string[] => ids.map((id) => names.get(id)).filter((x): x is string => Boolean(x));

/** The continuity text of a later AI stage's system prompt, or null when there is nothing to say. */
export function renderContinuity(c: Continuity, jobGuide: Guide): string | null {
  const comps = new Map(allCompetencies(jobGuide).map((x) => [x.id, x.name]));
  const questions = new Map<string, string>();
  for (const r of jobGuide.rounds) questionPlan(r).forEach((q, k) => questions.set(`${r.id}#${k}`, q.text));
  const covered = namesOf(c.competencyIds, comps);
  const asked = namesOf(c.questionIds, questions);
  const gaps = namesOf(c.gapIds, comps);
  if (covered.length === 0 && asked.length === 0 && gaps.length === 0) return null;
  const lines = ["Earlier stages of this application (topics only):"];
  if (covered.length) lines.push(`- Topics already covered, so do not cover them again: ${covered.join("; ")}.`);
  if (asked.length) lines.push(`- Planned questions already asked in earlier stages, so never repeat them:\n${asked.map((q) => `  - ${q}`).join("\n")}`);
  if (gaps.length) lines.push(`- Not yet evidenced, so probe where it fits this stage's plan: ${gaps.join("; ")}.`);
  lines.push("You know nothing else about earlier stages: no scores, ratings, decisions or what the candidate said. Never guess it and never ask the candidate to repeat it.");
  return lines.join("\n");
}

export async function continuityPrompt(db: Db, candidate: SessionRow, app: PlanApp, job: { guide: Guide }): Promise<string | null> {
  return renderContinuity(await buildContinuity(db, candidate, app, job.guide), job.guide);
}
