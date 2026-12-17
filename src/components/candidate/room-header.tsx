"use client";

import type { ReactNode } from "react";
import { formatClock } from "@/lib/format";
import * as W from "./wording";

/** The room's top bar: the agency, the recording badge, the clock, and the interview parts as a line and a segment bar. */
export function RoomHeader({
  brand,
  offline,
  recording,
  elapsed,
  total,
  parts,
  roundIndex,
  demo,
}: {
  brand: ReactNode;
  offline: boolean;
  recording: boolean;
  elapsed: number;
  total: number;
  parts: { title: string }[];
  roundIndex: number;
  demo: boolean;
}) {
  const partTitle = parts[roundIndex]?.title;
  return (
    <header inert={offline} className="px-4 pt-3 sm:px-6 [@media(max-height:420px)]:pt-1">
      <div className="mx-auto flex max-w-6xl items-center gap-3">
        <div className="min-w-0 flex-1">{brand}</div>
        {recording && (
          <p className="text-caption flex shrink-0 items-center gap-2 rounded-pill bg-room-quiet px-3 py-1 font-medium">
            <span aria-hidden className="size-2 rounded-full bg-room-rec motion-safe:animate-pulse" />
            {W.RECORDING_ON}
          </p>
        )}
        <span className="num text-caption shrink-0 rounded-pill bg-room-quiet px-3 py-1 whitespace-nowrap text-room-ink-2">
          <span className="sr-only">Time used: </span>
          <span className="text-room-ink">{formatClock(elapsed)}</span> <span aria-hidden>/</span>
          <span className="sr-only"> of </span> {formatClock(total)}
        </span>
      </div>
      <div className="mx-auto mt-2 flex max-w-6xl items-center gap-3 [@media(max-height:420px)]:mt-1">
        <p className="text-caption min-w-0 truncate text-room-ink-2">
          Part {roundIndex + 1} of {parts.length}
          {partTitle ? <span className="hidden sm:inline">: {partTitle}</span> : null}
        </p>
        <ol className="flex min-w-24 flex-1 items-center gap-1" aria-label="Interview parts">
          {parts.map((r, i) => (
            <li key={i} className="min-w-0 flex-1" aria-current={i === roundIndex ? "step" : undefined}>
              <span className="sr-only">
                Part {i + 1}
                {r.title ? `: ${r.title}` : ""}, {i < roundIndex ? "done" : i === roundIndex ? "current" : "not yet"}
              </span>
              <div aria-hidden className={`h-1 rounded-full ${i < roundIndex ? "bg-room-ink-2" : i === roundIndex ? "bg-accent-on-dark" : "bg-room-quiet"}`} />
            </li>
          ))}
        </ol>
      </div>
      {demo && <p className="text-caption mx-auto mt-1 max-w-6xl text-room-warn [@media(max-height:420px)]:hidden">Demonstration, scripted interviewer</p>}
    </header>
  );
}
