"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "./button";

/**
 * Inline two-step confirm: the trigger is replaced by the question, an optional `consequence`, the confirm
 * button and Cancel. Without `onConfirm` the confirm button submits the surrounding form. With it, the group
 * closes when the promise resolves and stays open when it rejects.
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

  useEffect(() => {
    if (!touched.current) return;
    if (armed) (questionEl.current ?? cancel.current)?.focus();
    else trigger.current?.focus();
  }, [armed]);

  const changeArmed = (next: boolean, sayCancelled = true) => {
    touched.current = true;
    setArmed(next);
    setSaid(next ? `Confirm: ${confirmLabel}, or cancel. Nothing has been changed yet.` : sayCancelled ? "Cancelled." : "");
  };

  const { pending: formPending } = useFormStatus();
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !formPending) changeArmed(false, false);
    wasPending.current = formPending;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formPending]);

  const confirm = async () => {
    if (!onConfirm) return;
    setBusy(true);
    try {
      await onConfirm();
      changeArmed(false, false);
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
            <Button type="button" ref={cancel} disabled={working} onClick={() => changeArmed(false)}>
              Cancel
            </Button>
          </span>
        </div>
      ) : (
        <Button type="button" ref={trigger} onClick={() => changeArmed(true)}>
          {label}
        </Button>
      )}
      <span role="status" className="sr-only">
        {said}
      </span>
    </div>
  );
}
