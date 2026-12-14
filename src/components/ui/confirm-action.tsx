"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "./button";

/**
 * Inline two-step confirm for destructive actions (no modal). The trigger is replaced by a group:
 * the question (focused, so Enter cannot confirm by accident), an optional `consequence` slot that is
 * announced with it, the confirm button and Cancel. Cancel returns focus to the trigger.
 *
 * Without `onConfirm` the confirm button is type="submit" for the surrounding form (as ConfirmButton was).
 * With `onConfirm` it is type="button"; the group closes when the promise resolves. If it rejects the group
 * stays open so the caller can show the error.
 */
export function ConfirmAction({
  label,
  confirmLabel,
  question,
  consequence,
  tone = "danger",
  pending,
  onConfirm,
}: {
  label: string;
  confirmLabel: string;
  question?: string;
  consequence?: ReactNode;
  tone?: "danger" | "default";
  pending?: boolean;
  onConfirm?: () => void | Promise<void>;
}) {
  const [armed, setArmed] = useState(false);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const questionEl = useRef<HTMLParagraphElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const touched = useRef(false);
  const questionId = useId();
  const consequenceId = useId();

  // Move focus only after the user has acted: never on first render.
  useEffect(() => {
    if (!touched.current) return;
    if (armed) (questionEl.current ?? cancel.current)?.focus();
    else trigger.current?.focus();
  }, [armed]);

  // Only Cancel says "Cancelled.": after a confirm the caller's own result message is the news.
  const set = (next: boolean, say = true) => {
    touched.current = true;
    setArmed(next);
    setSaid(next ? `Confirm: ${confirmLabel}, or cancel. Nothing has been changed yet.` : say ? "Cancelled." : "");
  };

  // Inside <form action={serverAction}> the group disarms by itself when the action has finished.
  const { pending: formPending } = useFormStatus();
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !formPending) set(false, false);
    wasPending.current = formPending;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formPending]);

  const confirm = async () => {
    if (!onConfirm) return;
    setBusy(true);
    try {
      await onConfirm();
      set(false, false);
    } finally {
      setBusy(false);
    }
  };

  const working = Boolean(pending || busy || formPending);

  return (
    <div className="inline-flex max-w-full flex-wrap items-center gap-2">
      {armed ? (
        <div
          role="group"
          {...(question ? { "aria-labelledby": questionId } : { "aria-label": confirmLabel })}
          aria-describedby={consequence ? consequenceId : undefined}
          className="ui-confirm flex max-w-full flex-col items-start gap-3"
        >
          {question && (
            <p id={questionId} ref={questionEl} tabIndex={-1} className="text-callout">
              {question}
            </p>
          )}
          {consequence && (
            <div id={consequenceId} className="text-body text-ink-2">
              {consequence}
            </div>
          )}
          <span className="inline-flex flex-wrap items-center gap-2">
            <Button
              type={onConfirm ? "button" : "submit"}
              variant={tone === "danger" ? "danger" : "primary"}
              loading={working}
              onClick={onConfirm ? confirm : undefined}
            >
              {confirmLabel}
            </Button>
            <Button type="button" ref={cancel} disabled={working} onClick={() => set(false)}>
              Cancel
            </Button>
          </span>
        </div>
      ) : (
        <Button type="button" ref={trigger} onClick={() => set(true)}>
          {label}
        </Button>
      )}
      <span role="status" className="sr-only">
        {said}
      </span>
    </div>
  );
}
