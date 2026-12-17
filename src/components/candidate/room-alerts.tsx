"use client";

import { useEffect, useRef } from "react";
import { RoomIcon } from "./room-icons";
import type { CandidateConfig } from "./types";
import * as W from "./wording";

const BLOCKED = {
  microphone: { title: "Your microphone stopped working.", fix: "Check that it is connected and that this page may use it, then reload this page: the interview continues where it stopped." },
  recognition: { title: "Your speech cannot be turned into text here.", fix: "Check your internet connection and that this page may use your microphone, then reload this page: the interview continues where it stopped." },
} as const;
export type Blocked = keyof typeof BLOCKED;

/** Covers the whole room while the connection is lost, and takes focus when it appears. */
export function OfflineOverlay() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-room/95 p-6 text-center" role="alert" tabIndex={-1} ref={ref}>
      <div>
        <div className="mx-auto size-8 animate-spin rounded-full border-2 border-room-edge border-t-room-ink motion-reduce:animate-none" aria-hidden />
        <p className="text-title3 mt-4">Reconnecting…</p>
        <p className="text-caption mt-1 max-w-sm text-room-ink-2">{W.PAUSED}</p>
      </div>
    </div>
  );
}

/** Says why the candidate cannot be heard, how to fix it, and whom to contact if that fails. */
export function MicAlert({ why, config }: { why: Blocked; config: CandidateConfig }) {
  return (
    <div role="alert" className="mx-auto mt-3 w-full max-w-3xl px-4 sm:px-6">
      <div className="flex gap-3 rounded-card bg-room-warn/10 px-4 py-3 text-room-warn ring-1 ring-room-warn/40">
        <RoomIcon name="alert" />
        <div>
          <p className="text-callout">{BLOCKED[why].title}</p>
          <p className="mt-1">This interview is answered by voice only. {BLOCKED[why].fix} If that does not work, contact {config.privacyContact ?? `the recruiter at ${config.agencyName}`} to ask for a different way to take part.</p>
          <button type="button" className="ui-btn mt-3 contrast-more:border-room-edge" onClick={() => window.location.reload()}>
            Reload and try again
          </button>
        </div>
      </div>
    </div>
  );
}
