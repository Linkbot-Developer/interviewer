import type { ApplicationView, StageDecision } from "@/lib/stages/types";

/** One stage of an application as the recruiter's page sees it. */
export type StageRow = ApplicationView["stages"][number];

/**
 * Which stage `?stage=N` may open, and nothing else. The answer comes only from the stages the loader returned
 * for THIS viewer: a blind second rater, a stage that is not in the list, a later stage and an earlier stage
 * whose decision is still withheld (the rater has not rated this stage yet) all give null, and the page then
 * shows the stage it was opened on. The number is never used to read data on its own.
 */
export function pickStage(view: ApplicationView | null, requested: string | undefined, currentCandidateId: string, blind: boolean): StageRow | null {
  if (!view || blind || !requested || !/^[1-9]\d{0,2}$/.test(requested)) return null;
  const n = Number(requested);
  const current = view.stages.find((s) => s.candidateId === currentCandidateId);
  const wanted = view.stages.find((s) => s.n === n);
  if (!current || !wanted || !wanted.candidateId) return null;
  if (wanted.candidateId === currentCandidateId) return wanted;
  // Only an earlier stage, and only once the server has released its decision.
  return wanted.n < current.n && wanted.decision !== undefined ? wanted : null;
}

/** A stage of the plan: the ones with a session come from the loader, the rest are placeholders ("Stage 3", planned, no session yet). */
export type PlanStage = { n: number; title: string; kind: "ai" | "meeting"; state: StageRow["state"]; linkState: StageRow["linkState"]; candidateId: string | null; decision?: StageDecision; dateWindow?: StageRow["dateWindow"] };
/** The loader lists only stages that have a session; a gated application has just stage 1 until Advance. Fill the rest of the plan so the track shows every step. */
export function planStages(stages: StageRow[], planLength: number): PlanStage[] {
  const out: PlanStage[] = [...stages];
  for (let n = stages.length + 1; n <= planLength; n++) out.push({ n, title: `Stage ${n}`, kind: "ai", state: "planned", linkState: "none", candidateId: null });
  return out;
}

/** The words for a stage decision. The stored value `proceed` is shown as "Advanced". */
export const STAGE_DECISION_WORD: Record<StageDecision, string> = { proceed: "Advanced", hold: "On hold", reject: "Rejected", shortlist: "Shortlisted" };

export type StageChoice = "advance" | "shortlist" | "hold" | "reject";
export const CHOICE_DECISION: Record<StageChoice, StageDecision> = { advance: "proceed", shortlist: "shortlist", hold: "hold", reject: "reject" };
export const DECISION_CHOICE: Record<StageDecision, StageChoice> = { proceed: "advance", shortlist: "shortlist", hold: "hold", reject: "reject" };

/** The buttons of the decision bar, in order. Reject is always last. */
export const stageChoices = (isFinal: boolean): StageChoice[] => [isFinal ? "shortlist" : "advance", "hold", "reject"];
export const CHOICE_LABEL: Record<StageChoice, string> = { advance: "Advance", shortlist: "Shortlist", hold: "Hold", reject: "Reject" };

/** What the status line says before anything is decided. Advance only offers the next link; it sends nothing. */
export function undecidedLine(isFinal: boolean, nextStageN: number | null): string {
  return isFinal || nextStageN === null ? "No decision yet" : `No decision yet. Advance lets you send the Stage ${nextStageN} link. Nothing is sent automatically.`;
}

/** The consequence text of a reject on a multi-stage application, written out before the click. */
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

/** A stage that ended because of a technical event: deciding it needs an explicit acknowledgement first. */
export const INTERRUPTED_REASONS = ["connection_lost", "time_limit"] as const;
export const isInterrupted = (endedReason: string | null | undefined): boolean => Boolean(endedReason && (INTERRUPTED_REASONS as readonly string[]).includes(endedReason));

/**
 * A stage's date window as text. The locale is fixed (en-GB) and the zone is passed in, so the same instant reads the same on
 * the server and in the browser. With no zone it is UTC, which is what the server can say truthfully; the browser swaps in its own zone after load.
 */
export function windowText(w: { openAt: number; closeAt: number }, timeZone = "UTC"): string {
  const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone });
  const end = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone });
  return `${day.format(w.openAt)} to ${end.format(w.closeAt)}`;
}
