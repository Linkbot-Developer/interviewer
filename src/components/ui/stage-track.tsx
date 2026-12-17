import type { ReactNode } from "react";
import type { StageState } from "@/lib/stages/types";

type TrackState = "done" | "current" | "upcoming" | "closed";
export type TrackStage = { title: string; state: TrackState };

const SHAPE: Record<TrackState, ReactNode> = {
  done: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M6.5 10.2l2.4 2.4 4.6-4.8" />
    </>
  ),
  current: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M10 2a8 8 0 0 1 0 16z" fill="currentColor" />
    </>
  ),
  upcoming: <circle cx="10" cy="10" r="8" />,
  closed: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M7.2 7.2l5.6 5.6M12.8 7.2l-5.6 5.6" />
    </>
  ),
};

const WORD: Record<TrackState, string> = {
  done: "done",
  current: "current",
  upcoming: "not started",
  closed: "will not happen",
};

const FINAL: ReadonlySet<StageState> = new Set<StageState>(["advanced", "shortlisted", "rejected"]);

/** One shaped step per stage, with screen-reader text per step, and `label` beside them. Renders nothing for no stages. */
export function StageTrack({ stages, label }: { stages: TrackStage[]; label: string }) {
  if (stages.length === 0) return null;
  return (
    <div className="ui-stage-track">
      <ol aria-label="Stages" className="ui-stage-steps">
        {stages.map((s, i) => (
          <li key={i} data-state={s.state} aria-current={s.state === "current" ? "step" : undefined} className="ui-stage-step">
            <svg aria-hidden viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" focusable="false">
              {SHAPE[s.state]}
            </svg>
            <span className="sr-only">{`Stage ${i + 1}, ${s.title}, ${WORD[s.state]}`}</span>
          </li>
        ))}
      </ol>
      <span className="text-caption text-ink-2">{label}</span>
    </div>
  );
}

/**
 * Maps a person's stage states, ordered by `n`, to a track and its label.
 * - Cancelled stages, and every stage after a rejection, are closed.
 * - Stages before the last reached one are done; the last reached one is done if its decision is final, else current.
 * - With no current stage, the first planned stage after the last reached one becomes current.
 * - The label names the current stage and ends "· Missed" when that stage was missed.
 */
export function stageTrack(stages: { n: number; title: string; state: StageState }[]): { stages: TrackStage[]; label: string } {
  const list = [...stages].sort((a, b) => a.n - b.n);
  const rejected = list.findIndex((s) => s.state === "rejected");
  const closed = (i: number) => list[i]!.state === "cancelled" || (rejected >= 0 && i > rejected);
  const reached = (i: number) => !closed(i) && list[i]!.state !== "planned";
  const last = list.map((_, i) => reached(i)).lastIndexOf(true);
  const states: TrackState[] = list.map((s, i) => {
    if (closed(i)) return "closed";
    if (i < last) return "done";
    if (i === last) return FINAL.has(s.state) ? "done" : "current";
    return "upcoming";
  });
  if (!states.includes("current")) {
    const next = states.findIndex((st, i) => i > last && st === "upcoming");
    if (next >= 0) states[next] = "current";
  }
  const currentAt = states.indexOf("current");
  const cur = currentAt >= 0 ? currentAt : Math.max(last, 0);
  const at = list[cur];
  const label = at ? `Stage ${cur + 1} of ${list.length} · ${at.title}${at.state === "missed" ? " · Missed" : ""}` : "";
  return { stages: list.map((s, i) => ({ title: s.title, state: states[i]! })), label };
}
