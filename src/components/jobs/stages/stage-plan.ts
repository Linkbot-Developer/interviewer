import type { Guide } from "@/lib/guide/schema";
import type { StageDef, StageMode } from "@/lib/stages/types";

// The one place the jobs screens know about stage plans. The presets and the plan check are the server's
// (`@/lib/stages/presets`); they are re-exported here so the screens import from one file. The server stays the
// authority: a local issue never blocks a submit; what `saveJobStages` answers is what the person reads on Save.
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

/** The job's default mode. A job without one is combined. */
export const jobStageMode = (job: object): StageMode => asMode((job as { stageMode?: unknown }).stageMode);

/** The job's stage plan, or null (one implicit stage holding every round). */
export function jobStages(job: object): StageDef[] | null {
  const s = (job as { stages?: unknown }).stages;
  return Array.isArray(s) && s.length > 0 ? (s as StageDef[]) : null;
}

/** A job "has stages" when its plan has two or more. Combined jobs without a plan keep today's screens exactly. */
export const hasStages = (job: object): boolean => (jobStages(job)?.length ?? 0) > 1;

/** "Stage 2 of 3: Deep dive" */
export const stageHeading = (n: number, m: number, title: string) => `Stage ${n} of ${m}: ${title}`;

/** "AI interview · 20 min" / "Person, in a meeting · 45 min" */
export const stageKindLine = (s: Pick<StageDef, "kind" | "lengthMin">) => `${s.kind === "ai" ? "AI interview" : "Person, in a meeting"} · ${s.lengthMin} min`;

export const stageMinutes = (guide: Guide, roundIds: string[]) => guide.rounds.filter((r) => roundIds.includes(r.id)).reduce((n, r) => n + r.minutes, 0);

/** Which stage (index) holds a round, or -1. */
export const stageOfRound = (stages: StageDef[], roundId: string) => stages.findIndex((s) => s.roundIds.includes(roundId));

/** An AI stage's length is added up from its rounds; a meeting stage keeps the length the recruiter chose. */
export const relength = (guide: Guide, stages: StageDef[]): StageDef[] =>
  stages.map((s) => (s.kind === "ai" ? { ...s, lengthMin: Math.max(1, stageMinutes(guide, s.roundIds)) } : s));

/** Moves one round into stage `to` (keeping guide order inside it); AI stage lengths are re-added. */
export function assignRound(guide: Guide, stages: StageDef[], roundId: string, to: number): StageDef[] {
  const next = stages.map((s) => ({ ...s, roundIds: s.roundIds.filter((id) => id !== roundId) }));
  const target = next[to];
  if (target) {
    const ids = new Set([...target.roundIds, roundId]);
    next[to] = { ...target, roundIds: guide.rounds.filter((r) => ids.has(r.id)).map((r) => r.id) };
  }
  return relength(guide, next);
}
