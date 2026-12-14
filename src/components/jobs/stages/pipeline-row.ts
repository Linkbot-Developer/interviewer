import type { IconName } from "@/components/ui/icon";
import type { StatusKey } from "@/components/ui/status-chip";
import { stageTrack } from "@/components/ui/stage-track";
import { STALLED_DAYS, type PipelineRow, type PipelineStage } from "@/lib/stages/types";
import { EARLY_MIN, formatIn } from "./schedule";

// What a pipeline row says and offers, computed from the server's row. Nothing here decides anything about a candidate:
// the one button comes from `row.nextAction`, and the pipeline never advances, holds or rejects anyone.

const DAY = 86_400_000;
const first = (name: string) => name.trim().split(/\s+/)[0] || name;

/** "today", "1 day ago", "3 days ago". */
export function ago(ms: number, now: number): string {
  const d = Math.floor((now - ms) / DAY);
  return d <= 0 ? "today" : d === 1 ? "1 day ago" : `${d} days ago`;
}

const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** The stage the track marks as current, which is where this person is. */
export function currentStage(row: PipelineRow): PipelineStage | null {
  if (row.stages.length === 0) return null;
  const { stages } = stageTrack(row.stages);
  const i = stages.findIndex((s) => s.state === "current");
  const at = i >= 0 ? i : stages.findIndex((s) => s.state === "upcoming");
  return [...row.stages].sort((a, b) => a.n - b.n)[at >= 0 ? at : row.stages.length - 1] ?? null;
}

export type WaitingLine = { icon: IconName; text: string; stalled: boolean };

/** One line that says who we are waiting on (an icon and words, never colour alone). `tz` is the reader's zone. */
export function waitingLine(row: PipelineRow, now: number, tz: string): WaitingLine | null {
  const cur = currentStage(row);
  if (row.status === "rejected") {
    const cancelled = [...row.stages].sort((a, b) => a.n - b.n).find((s) => s.state === "cancelled");
    return { icon: "x", text: cancelled ? `Stage ${cancelled.n} link cancelled` : "Application ended", stalled: false };
  }
  if (row.status === "shortlisted") return { icon: "check", text: "Shortlisted", stalled: false };
  if (row.status === "closed") return { icon: "x", text: "Closed", stalled: false };
  if (!cur) return null;
  if (cur.state === "missed") {
    const closed = cur.dateWindow?.closeAt;
    return { icon: "alert", text: closed ? `Time passed ${ago(closed, now)} · not opened` : "Time passed · not opened", stalled: false };
  }
  const stalledDays = cur.stalledDays ?? 0;
  const stalled = stalledDays >= STALLED_DAYS;
  const lead = stalled ? `Stalled ${stalledDays} days · ` : "";
  if (row.waitingOn === "candidate") {
    // This app never emails the link: "made" is when the recruiter created it, not when anyone received it.
    if (cur.state === "started") return { icon: "clock", text: `${lead}Interview in progress`, stalled };
    const made = row.waitingSince ? ` · link made ${day(row.waitingSince)}` : "";
    return { icon: stalled ? "alert" : "clock", text: `${lead}Not started yet${made}`, stalled };
  }
  if (row.waitingOn === "recruiter") {
    const sinceWord = row.nextAction === "send_link" ? "advanced" : "finished";
    const since = row.waitingSince ? ` · ${sinceWord} ${ago(row.waitingSince, now)}` : "";
    return { icon: stalled ? "alert" : "clock", text: `${lead}${row.nextAction === "send_link" ? "Waiting for you to get the link" : "Waiting for you"}${since}`, stalled };
  }
  if (row.waitingOn === "scheduled") {
    const w = cur.dateWindow;
    return { icon: "clock", text: w ? `Scheduled · ${formatIn(w.openAt + EARLY_MIN * 60_000, tz)} (your time)` : "Scheduled", stalled: false };
  }
  return null;
}

export type RowAction = { kind: "link" | "send" | "regenerate" | "reschedule"; label: string; primary: boolean; href?: string; candidateId: string };

/** The one action on a row, from the server's `nextAction`. "Review" and "Decide" open the candidate page; they decide nothing. */
export function rowAction(row: PipelineRow): RowAction | null {
  const cur = currentStage(row);
  const id = cur?.candidateId;
  if (!id) return null;
  // The link was made but the candidate has not opened it: the recruiter may have lost it (it is shown once), so offer a new one.
  if (!row.nextAction && row.waitingOn === "candidate" && cur?.state === "open") return { kind: "regenerate", label: "Get new link", primary: false, candidateId: id };
  if (!row.nextAction) return null;
  const page = `/dashboard/candidates/${id}`;
  const stalled = (cur?.stalledDays ?? 0) >= STALLED_DAYS;
  switch (row.nextAction) {
    case "review":
      return { kind: "link", label: "Review", primary: true, href: page, candidateId: id };
    case "advance":
      return { kind: "link", label: "Decide", primary: true, href: `${page}#decision`, candidateId: id };
    case "send_link":
      // Primary when we owe the link; default weight when the candidate has gone quiet and this is a re-send.
      return { kind: "send", label: "Get link", primary: row.waitingOn === "recruiter" && !stalled, candidateId: id };
    case "reschedule":
      return { kind: "reschedule", label: "Reschedule", primary: true, candidateId: id };
  }
}

/** At most one chip on a row: the outcome, or a hold. Everything else is the waiting line. */
export function rowChip(row: PipelineRow): StatusKey | null {
  if (row.status === "rejected") return "reject";
  if (row.status === "shortlisted") return "shortlist";
  if (row.status === "closed") return "withdrawn";
  const cur = currentStage(row);
  if (cur?.decision === "hold" || cur?.state === "held") return "hold";
  if (cur?.state === "missed") return "expired";
  return null;
}

export type PipelineFilter = "all" | "you" | "candidates";

/**
 * Who comes first. The server lists applications oldest first. People waiting on the recruiter come first (longest waiting first), then
 * everyone else newest first, so someone just invited is at the top of the list, not hidden behind "Show more".
 */
export function orderRows(rows: PipelineRow[]): PipelineRow[] {
  const you = rows.filter((r) => r.waitingOn === "recruiter");
  const rest = rows.filter((r) => r.waitingOn !== "recruiter").reverse();
  return [...you, ...rest];
}

export function filterRows(rows: PipelineRow[], f: PipelineFilter): PipelineRow[] {
  if (f === "you") return rows.filter((r) => r.waitingOn === "recruiter");
  if (f === "candidates") return rows.filter((r) => r.waitingOn === "candidate");
  return rows;
}

export const countFor = (rows: PipelineRow[], f: PipelineFilter) => filterRows(rows, f).length;

/** The sentence a screen reader hears for a row (name, where they are, what we wait on, the action). */
export function rowLabel(row: PipelineRow, line: WaitingLine | null, action: RowAction | null): string {
  const { label } = stageTrack(row.stages);
  return [row.name, label, line?.text, action?.label].filter(Boolean).join(", ");
}
