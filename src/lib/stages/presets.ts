import type { Guide } from "@/lib/guide/schema";
import type { StageDef, StageMode, StagePreset } from "./types";

// Presets follow reports/a1-scientist.md section 1: cheap and broad first, structured depth in the middle, trade-offs
// and mutual fit last. Round ids are partitioned by round type, so every round lands in exactly one stage.

type Round = Guide["rounds"][number];

const minutes = (rounds: Round[]) => Math.max(1, rounds.reduce((n, r) => n + r.minutes, 0));

const stageOf = (id: string, title: string, rounds: Round[]): StageDef => ({ id, title, roundIds: rounds.map((r) => r.id), kind: "ai", lengthMin: minutes(rounds) });

const ofTypes = (guide: Guide, types: Round["type"][]) => guide.rounds.filter((r) => types.includes(r.type));

const oneSession = (guide: Guide): StageDef[] => [stageOf("session", "Interview", guide.rounds)];

/** The three presets for a guide. A preset the guide cannot fill (a stage would have no round) falls back to one session. */
export function stagePresets(guide: Guide): StagePreset[] {
  const screen = ofTypes(guide, ["intro", "behavioral"]);
  const deep = ofTypes(guide, ["technical"]);
  const final = ofTypes(guide, ["situational", "candidate_questions", "wrap_up"]);
  const deepWithRest = guide.rounds.filter((r) => !screen.includes(r));

  const three = screen.length > 0 && deep.length > 0 && final.length > 0;
  const two = screen.length > 0 && deepWithRest.length > 0;
  return [
    {
      id: "three",
      label: "Screen / Deep dive / Final",
      stages: three ? [stageOf("screen", "Screen", screen), stageOf("deep_dive", "Deep dive", deep), stageOf("final", "Final", final)] : oneSession(guide),
      ...(three ? {} : { fallback: true }),
    },
    {
      id: "two",
      label: "Screen + Deep dive",
      stages: two ? [stageOf("screen", "Screen", screen), stageOf("deep_dive", "Deep dive", deepWithRest)] : oneSession(guide),
      ...(two ? {} : { fallback: true }),
    },
    { id: "later", label: "One session now, plan stages later", stages: oneSession(guide) },
  ];
}

export type StagePlanCheck = { ok: boolean; issues: string[]; /** Advice that does not block saving. */ warnings: string[] };

/** Plain-sentence check of a stage plan against the guide. Issues block; warnings do not. */
export function validateStagePlan(guide: Guide, mode: StageMode, stages: StageDef[]): StagePlanCheck {
  const issues: string[] = [];
  const warnings: string[] = [];
  if (stages.length === 0) return { ok: false, issues: ["Add at least one stage."], warnings };
  if (mode === "combined" && stages.length > 1) issues.push("Combined mode runs every round in one session. Use one stage, or switch to separate or step-by-step rounds.");

  const roundById = new Map(guide.rounds.map((r) => [r.id, r]));
  const seenIds = new Set<string>();
  const placed = new Map<string, number>();
  stages.forEach((s, i) => {
    const label = s.title.trim() ? `Stage ${i + 1} (${s.title.trim()})` : `Stage ${i + 1}`;
    if (!s.title.trim()) issues.push(`Stage ${i + 1} needs a title.`);
    if (!s.id.trim() || seenIds.has(s.id)) issues.push(`${label} must have its own unique id (two stages share the same id).`);
    seenIds.add(s.id);
    if (!Number.isFinite(s.lengthMin) || s.lengthMin <= 0) issues.push(`${label} needs a length above zero minutes.`);
    if (s.roundIds.length === 0) issues.push(`${label} has no rounds.`);
    if (s.kind === "meeting" && !s.provider) issues.push(`${label} is a meeting: pick the meeting platform.`);
    for (const rid of s.roundIds) {
      if (!roundById.has(rid)) issues.push(`${label} uses a round that is not in the guide.`);
      else placed.set(rid, (placed.get(rid) ?? 0) + 1);
    }
  });
  for (const r of guide.rounds) {
    const n = placed.get(r.id) ?? 0;
    if (n === 0) issues.push(`The round "${r.title}" is not in any stage.`);
    if (n > 1) issues.push(`The round "${r.title}" is in more than one stage.`);
  }

  // A competency should be measured in one place: two home stages means the same thing is measured twice.
  const home = new Map<string, Set<number>>();
  stages.forEach((s, i) => {
    for (const rid of s.roundIds) for (const c of roundById.get(rid)?.competencies ?? []) home.set(c.id, (home.get(c.id) ?? new Set()).add(i));
  });
  for (const [cid, where] of home) {
    if (where.size > 1) {
      const name = guide.rounds.flatMap((r) => r.competencies).find((c) => c.id === cid)?.name ?? cid;
      warnings.push(`"${name}" is measured in more than one stage. Give each competency one home stage unless you mean to re-check it.`);
    }
  }
  return { ok: issues.length === 0, issues, warnings };
}
