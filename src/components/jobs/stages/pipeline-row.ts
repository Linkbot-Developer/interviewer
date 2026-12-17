// What a pipeline row says and offers, computed from the server's row.

import type { IconName } from "@/components/ui/icon";
import type { StatusKey } from "@/components/ui/status-chip";
import { stageTrack } from "@/components/ui/stage-track";
import { STALLED_DAYS, type PipelineRow, type PipelineStage } from "@/lib/stages/types";
import { shortDay } from "@/lib/format";
import { DAY_MS } from "@/lib/time-units";
import { EARLY_MS, formatIn } from "./schedule";

/** "today", "1 day ago", "3 days ago". */
export function ago(ms: number, now: number): string {
  const d = Math.floor((now - ms) / DAY_MS);
  return d <= 0 ? "today" : d === 1 ? "1 day ago" : `${d} days ago`;
}

const byStageNumber = (stages: PipelineStage[]) => [...stages].sort((a, b) => a.n - b.n);

/** The stage the track marks as current, which is where this person is. */
export function currentStage(row: PipelineRow): PipelineStage | null {
  if (row.stages.length === 0) return null;
  const { stages } = stageTrack(row.stages);
  const i = stages.findIndex((s) => s.state === "current");
  const at = i >= 0 ? i : stages.findIndex((s) => s.state === "upcoming");
  return byStageNumber(row.stages)[at >= 0 ? at : row.stages.length - 1] ?? null;
}

type WaitingLine = { icon: IconName; text: string; stalled: boolean };

/** One line that says who we are waiting on, as an icon and words. `tz` is the reader's zone. */
export function waitingLine(row: PipelineRow, now: number, tz: string): WaitingLine | null {
  if (row.status === "rejected") {
    const cancelled = byStageNumber(row.stages).find((s) => s.state === "cancelled");
    return { icon: "x", text: cancelled ? `Stage ${cancelled.n} link cancelled` : "Application ended", stalled: false };
  }
  if (row.status === "shortlisted") return { icon: "check", text: "Shortlisted", stalled: false };
  if (row.status === "closed") return { icon: "x", text: "Closed", stalled: false };
  const cur = currentStage(row);
  if (!cur) return null;
  if (cur.state === "missed") {
    const closed = cur.dateWindow?.closeAt;
    return { icon: "alert", text: closed ? `Time passed ${ago(closed, now)} · not opened` : "Time passed · not opened", stalled: false };
  }
  const stalledDays = cur.stalledDays ?? 0;
  const stalled = stalledDays >= STALLED_DAYS;
  const lead = stalled ? `Stalled ${stalledDays} days · ` : "";
  const icon = stalled ? "alert" : "clock";
  if (row.waitingOn === "candidate") {
    if (cur.state === "started") return { icon: "clock", text: `${lead}Interview in progress`, stalled };
    const made = row.waitingSince ? ` · link made ${shortDay(row.waitingSince)}` : "";
    return { icon, text: `${lead}Not started yet${made}`, stalled };
  }
  if (row.waitingOn === "recruiter") {
    const owesLink = row.nextAction === "send_link";
    const since = row.waitingSince ? ` · ${owesLink ? "advanced" : "finished"} ${ago(row.waitingSince, now)}` : "";
    return { icon, text: `${lead}${owesLink ? "Waiting for you to get the link" : "Waiting for you"}${since}`, stalled };
  }
  if (row.waitingOn === "scheduled") {
    const w = cur.dateWindow;
    return { icon: "clock", text: w ? `Scheduled · ${formatIn(w.openAt + EARLY_MS, tz)} (your time)` : "Scheduled", stalled: false };
  }
  return null;
}

export type RowAction = { kind: "link" | "send" | "regenerate" | "reschedule"; label: string; primary: boolean; href?: string; candidateId: string };

/** The one action on a row, from the server's `nextAction`. */
export function rowAction(row: PipelineRow): RowAction | null {
  const cur = currentStage(row);
  const id = cur?.candidateId;
  if (!cur || !id) return null;
  if (!row.nextAction && row.waitingOn === "candidate" && cur.state === "open") return { kind: "regenerate", label: "Get new link", primary: false, candidateId: id };
  if (!row.nextAction) return null;
  const page = `/dashboard/candidates/${id}`;
  const stalled = (cur.stalledDays ?? 0) >= STALLED_DAYS;
  switch (row.nextAction) {
    case "review":
      return { kind: "link", label: "Review", primary: true, href: page, candidateId: id };
    case "advance":
      return { kind: "link", label: "Decide", primary: true, href: `${page}#decision`, candidateId: id };
    case "send_link":
      return { kind: "send", label: "Get link", primary: row.waitingOn === "recruiter" && !stalled, candidateId: id };
    case "reschedule":
      return { kind: "reschedule", label: "Reschedule", primary: true, candidateId: id };
  }
}

/** At most one chip on a row: the outcome, a hold, or a missed stage. */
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

/** People waiting on the recruiter first, in the server's order (oldest first), then everyone else newest first. */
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

/** The sentence a screen reader hears for a row: name, where they are, what we wait on, the action. */
export function rowLabel(row: PipelineRow, line: WaitingLine | null, action: RowAction | null): string {
  const { label } = stageTrack(row.stages);
  return [row.name, label, line?.text, action?.label].filter(Boolean).join(", ");
}
