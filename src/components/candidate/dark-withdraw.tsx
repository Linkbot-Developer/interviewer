"use client";

import { useState } from "react";
import { focusHeading } from "./terminal-page";

/** "Stop and delete my data" with its inline confirmation, styled for the interview room's dark background. */
export function DarkWithdraw({ onConfirm, error, question, consequence }: { onConfirm: () => Promise<void>; error: string | null; question: string; consequence: string }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const quiet = "ui-btn ui-btn-quiet contrast-more:border-room-edge";
  return (
    <div className="max-w-full">
      {armed ? (
        <div role="group" aria-labelledby="dark-withdraw-q" className="flex flex-col items-center gap-3 text-center">
          <p id="dark-withdraw-q" tabIndex={-1} ref={focusHeading} className="text-callout max-w-prose outline-none">
            {question}
          </p>
          <p className="text-caption max-w-prose text-room-ink-2">{consequence}</p>
          <span className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              className="ui-btn ui-btn-danger"
              aria-disabled={busy || undefined}
              onClick={async () => {
                if (busy) return;
                setBusy(true);
                await onConfirm();
                setBusy(false);
              }}
            >
              {busy ? "Deleting…" : "Yes, delete my data"}
            </button>
            <button type="button" className={quiet} aria-disabled={busy || undefined} onClick={() => !busy && setArmed(false)}>
              Cancel
            </button>
          </span>
        </div>
      ) : (
        <button type="button" className={quiet} onClick={() => setArmed(true)}>
          Stop and delete my data
        </button>
      )}
      {error && (
        <p role="alert" className="text-caption mt-2 text-room-warn">
          {error}
        </p>
      )}
    </div>
  );
}
