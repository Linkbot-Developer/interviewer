import type { ReactNode } from "react";
import type { StageState } from "@/lib/stages/types";

export type TrackState = "done" | "current" | "upcoming" | "closed";
export type TrackStage = { title: string; state: TrackState };

// Four shapes, so a state is never colour alone: a tick in a ring (done), a dot in a ring (current),
// an empty ring (not started), a cross in a ring (will not happen). Strokes only, so forced-colors keeps them.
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
      {/* A half-filled disc reads as progress under way; a centre dot read as a radio button. */}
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

/**
 * Where a person is in a multi-stage interview: one shaped step per stage, and your `label`
 * ("Stage 2 of 3 · Deep dive") beside it. Each step carries text for screen readers
 * ("Stage 2, Deep dive, current"). Server-safe; renders nothing for an empty list.
 */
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
 * Maps a person's stage states (in order, `n` 1..m) to a track and its label.
 * - A stage is **done** once a later stage has been reached, or when its decision is final (advanced, shortlisted, rejected).
 * - The last stage reached is **current** (open, started, completed and waiting, held, or missed).
 * - With nothing reached yet, or after an advance, the next planned stage is **current**; later planned stages are **upcoming**.
 * - A **cancelled** stage, and every stage after a rejection, is **closed**.
 * A missed stage is current and its label ends "· Missed".
 */
export function stageTrack(stages: { n: number; title: string; state: StageState }[]): { stages: TrackStage[]; label: string } {
  const list = [...stages].sort((a, b) => a.n - b.n);
  const rejected = list.findIndex((s) => s.state === "rejected");
  const closed = (i: number) => list[i]!.state === "cancelled" || (rejected >= 0 && i > rejected);
  const reached = (i: number) => !closed(i) && list[i]!.state !== "planned";
  let last = -1;
  list.forEach((_, i) => {
    if (reached(i)) last = i;
  });
  const states: TrackState[] = list.map((s, i) => {
    if (closed(i)) return "closed";
    if (i < last) return "done";
    if (i === last) return ["advanced", "shortlisted", "rejected"].includes(s.state) ? "done" : "current";
    return "upcoming";
  });
  if (!states.includes("current")) {
    const next = states.findIndex((st, i) => i > last && st === "upcoming");
    if (next >= 0) states[next] = "current";
  }
  const cur = states.includes("current") ? states.indexOf("current") : Math.max(last, 0);
  const at = list[cur];
  const label = at ? `Stage ${cur + 1} of ${list.length} · ${at.title}${at.state === "missed" ? " · Missed" : ""}` : "";
  return { stages: list.map((s, i) => ({ title: s.title, state: states[i]! })), label };
}
