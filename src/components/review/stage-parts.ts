import type { ApplicationView, StageDecision } from "@/lib/stages/types";

export type StageRow = ApplicationView["stages"][number];

/**
 * The stage `?stage=N` may open: the current stage, or an earlier one whose decision the loader released to this viewer.
 * Anything else, and any request from a blind second rater, gives null.
 */
export function pickStage(view: ApplicationView | null, requested: string | undefined, currentCandidateId: string, blind: boolean): StageRow | null {
  if (!view || blind || !requested || !/^[1-9]\d{0,2}$/.test(requested)) return null;
  const n = Number(requested);
  const current = view.stages.find((s) => s.candidateId === currentCandidateId);
  const wanted = view.stages.find((s) => s.n === n);
  if (!current || !wanted || !wanted.candidateId) return null;
  if (wanted.candidateId === currentCandidateId) return wanted;
  return wanted.n < current.n && wanted.decision !== undefined ? wanted : null;
}

export type PlanStage = { n: number; title: string; kind: "ai" | "meeting"; state: StageRow["state"]; linkState: StageRow["linkState"]; candidateId: string | null; decision?: StageDecision; dateWindow?: StageRow["dateWindow"] };

/** The loader's stages followed by planned placeholders up to the plan length, so the track shows every step. */
export function planStages(stages: StageRow[], planLength: number): PlanStage[] {
  const out: PlanStage[] = [...stages];
  for (let n = stages.length + 1; n <= planLength; n++) out.push({ n, title: `Stage ${n}`, kind: "ai", state: "planned", linkState: "none", candidateId: null });
  return out;
}

export const STAGE_DECISION_WORD: Record<StageDecision, string> = { proceed: "Advanced", hold: "On hold", reject: "Rejected", shortlist: "Shortlisted" };

export type StageChoice = "advance" | "shortlist" | "hold" | "reject";
export const CHOICE_DECISION: Record<StageChoice, StageDecision> = { advance: "proceed", shortlist: "shortlist", hold: "hold", reject: "reject" };
export const DECISION_CHOICE: Record<StageDecision, StageChoice> = { proceed: "advance", shortlist: "shortlist", hold: "hold", reject: "reject" };

/** The buttons of the decision bar, in order. */
export const stageChoices = (isFinal: boolean): StageChoice[] => [isFinal ? "shortlist" : "advance", "hold", "reject"];
export const CHOICE_LABEL: Record<StageChoice, string> = { advance: "Advance", shortlist: "Shortlist", hold: "Hold", reject: "Reject" };

/** What the decision bar's status line says before anything is decided. */
export function undecidedLine(isFinal: boolean, nextStageN: number | null): string {
  return isFinal || nextStageN === null ? "No decision yet" : `No decision yet. Advance lets you send the Stage ${nextStageN} link. Nothing is sent automatically.`;
}

/** The consequences of rejecting a multi-stage application, shown before the reject is confirmed. */
export function rejectConsequence(name: string, laterStages: number): string {
  return [
    "This ends the process.",
    laterStages > 0
      ? `${laterStages === 1 ? "The later stage" : "The later stages"} will not happen: ${laterStages === 1 ? "its link is" : "their links are"} cancelled and any calendar invitation is withdrawn. Your calendar provider may notify ${name} of that.`
      : null,
    "You can still read everything. This is your decision, not the AI's.",
  ]
    .filter(Boolean)
    .join(" ");
}

const INTERRUPTED_REASONS: readonly string[] = ["connection_lost", "time_limit"];

/** True when the stage ended on a technical event, so deciding it needs an acknowledgement. */
export const isInterrupted = (endedReason: string | null | undefined): boolean => Boolean(endedReason && INTERRUPTED_REASONS.includes(endedReason));

/** A stage's date window as en-GB text in the given time zone, UTC by default. */
export function windowText(w: { openAt: number; closeAt: number }, timeZone = "UTC"): string {
  const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone });
  const end = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone });
  return `${day.format(w.openAt)} to ${end.format(w.closeAt)}`;
}
