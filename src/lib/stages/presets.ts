import type { Guide } from "@/lib/guide/schema";
import type { StageDef, StageMode, StagePreset } from "./types";

type Round = Guide["rounds"][number];

const stageOf = (id: string, title: string, rounds: Round[]): StageDef => ({
  id,
  title,
  roundIds: rounds.map((r) => r.id),
  kind: "ai",
  lengthMin: Math.max(1, rounds.reduce((n, r) => n + r.minutes, 0)),
});

const ofTypes = (guide: Guide, types: Round["type"][]) => guide.rounds.filter((r) => types.includes(r.type));

/** The three presets for a guide. A preset the guide cannot fill (a stage would have no round) falls back to one session. */
export function stagePresets(guide: Guide): StagePreset[] {
  const oneSession = () => [stageOf("session", "Interview", guide.rounds)];
  const preset = (id: string, label: string, stages: StageDef[] | null): StagePreset => (stages ? { id, label, stages } : { id, label, stages: oneSession(), fallback: true });

  const screen = ofTypes(guide, ["intro", "behavioral"]);
  const deep = ofTypes(guide, ["technical"]);
  const final = ofTypes(guide, ["situational", "candidate_questions", "wrap_up"]);
  const deepWithRest = guide.rounds.filter((r) => !screen.includes(r));

  const three = screen.length > 0 && deep.length > 0 && final.length > 0;
  const two = screen.length > 0 && deepWithRest.length > 0;
  return [
    preset("three", "Screen / Deep dive / Final", three ? [stageOf("screen", "Screen", screen), stageOf("deep_dive", "Deep dive", deep), stageOf("final", "Final", final)] : null),
    preset("two", "Screen + Deep dive", two ? [stageOf("screen", "Screen", screen), stageOf("deep_dive", "Deep dive", deepWithRest)] : null),
    { id: "later", label: "One session now, plan stages later", stages: oneSession() },
  ];
}

type StagePlanCheck = { ok: boolean; issues: string[]; warnings: string[] };

function competencyNames(guide: Guide): Map<string, string> {
  const names = new Map<string, string>();
  for (const r of guide.rounds) for (const c of r.competencies) if (!names.has(c.id)) names.set(c.id, c.name);
  return names;
}

/** Plain-sentence check of a stage plan against the guide. Issues block saving; warnings do not. */
export function validateStagePlan(guide: Guide, mode: StageMode, stages: StageDef[]): StagePlanCheck {
  const issues: string[] = [];
  const warnings: string[] = [];
  if (stages.length === 0) return { ok: false, issues: ["Add at least one stage."], warnings };
  if (mode === "combined" && stages.length > 1) issues.push("Combined mode runs every round in one session. Use one stage, or switch to separate or step-by-step rounds.");

  const roundById = new Map(guide.rounds.map((r) => [r.id, r]));
  const seenIds = new Set<string>();
  const placed = new Map<string, number>();
  stages.forEach((s, i) => {
    const title = s.title.trim();
    const label = title ? `Stage ${i + 1} (${title})` : `Stage ${i + 1}`;
    if (!title) issues.push(`Stage ${i + 1} needs a title.`);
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

  const home = new Map<string, Set<number>>();
  stages.forEach((s, i) => {
    for (const rid of s.roundIds) for (const c of roundById.get(rid)?.competencies ?? []) home.set(c.id, (home.get(c.id) ?? new Set()).add(i));
  });
  const names = competencyNames(guide);
  for (const [cid, where] of home) {
    if (where.size > 1) warnings.push(`"${names.get(cid) ?? cid}" is measured in more than one stage. Give each competency one home stage unless you mean to re-check it.`);
  }
  return { ok: issues.length === 0, issues, warnings };
}
