// What the jobs screens know about stage plans: the modes, the job's plan, and round-to-stage edits.
import type { Guide } from "@/lib/guide/schema";
import type { StageDef, StageMode } from "@/lib/stages/types";

export { stagePresets, validateStagePlan } from "@/lib/stages/presets";

export const MODE_OPTIONS: { value: StageMode; label: string; description: string }[] = [
  { value: "combined", label: "All in one interview", description: "Every round in one sitting, as interviews work today." },
  { value: "scheduled", label: "Stages on set dates", description: "Each stage has its own date, and opens at that time once you have advanced the candidate from the stage before." },
  { value: "gated", label: "Unlock stages one by one", description: "The candidate does one stage at a time, and you send the next link after you advance them." },
];

export const MODE_EXPLAINER =
  "You choose how the rounds of a job are run. All in one interview is one session with every round. In the other two, rounds are grouped into stages and each stage is its own session. Stages on set dates gives each stage a date and time. Unlock stages one by one has no dates up front: you send each link when you are ready. In both, a candidate moves to the next stage only when you press Advance. The AI never advances anyone.";

export const modeLabel = (m: StageMode) => MODE_OPTIONS.find((o) => o.value === m)!.label;

export const asMode = (v: unknown): StageMode => (v === "scheduled" || v === "gated" ? v : "combined");

export const jobStageMode = (job: object): StageMode => asMode((job as { stageMode?: unknown }).stageMode);

/** The job's stage plan, or null (one implicit stage holding every round). */
export function jobStages(job: object): StageDef[] | null {
  const s = (job as { stages?: unknown }).stages;
  return Array.isArray(s) && s.length > 0 ? (s as StageDef[]) : null;
}

/** A job "has stages" when its plan has two or more. */
export const hasStages = (job: object): boolean => (jobStages(job)?.length ?? 0) > 1;

export const stageHeading = (n: number, m: number, title: string) => `Stage ${n} of ${m}: ${title}`;

export const stageKindLine = (s: Pick<StageDef, "kind" | "lengthMin">) => `${s.kind === "ai" ? "AI interview" : "Person, in a meeting"} · ${s.lengthMin} min`;

/** The guide's rounds whose ids are listed, in guide order. */
export const roundsIn = (guide: Guide, roundIds: string[]) => guide.rounds.filter((r) => roundIds.includes(r.id));

export const stageOfRound = (stages: StageDef[], roundId: string) => stages.findIndex((s) => s.roundIds.includes(roundId));

/** Recomputes each AI stage's length from its rounds; meeting stages keep theirs. */
export const relength = (guide: Guide, stages: StageDef[]): StageDef[] =>
  stages.map((s) => (s.kind === "ai" ? { ...s, lengthMin: Math.max(1, roundsIn(guide, s.roundIds).reduce((n, r) => n + r.minutes, 0)) } : s));

/** Moves one round into stage `to`, in guide order, and recomputes AI stage lengths. */
export function assignRound(guide: Guide, stages: StageDef[], roundId: string, to: number): StageDef[] {
  const next = stages.map((s) => ({ ...s, roundIds: s.roundIds.filter((id) => id !== roundId) }));
  const target = next[to];
  if (target) next[to] = { ...target, roundIds: roundsIn(guide, [...target.roundIds, roundId]).map((r) => r.id) };
  return relength(guide, next);
}
