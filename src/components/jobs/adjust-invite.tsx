"use client";

import { useActionState, useEffect, useState } from "react";
import { adjustInvite, type AdjustInviteResult } from "@/app/dashboard/invites/actions";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { StatusChip } from "@/components/ui/status-chip";
import { AdjustmentFields, timeFactorLabel } from "./adjustment-fields";

/**
 * Change extra time and typed answers on an interview link that has not been used yet. The server refuses
 * a link that has started, and says so; this form shows that sentence.
 */
export function AdjustInvite({ candidateId, name, timeFactor: initialFactor, allowText: initialAllow }: { candidateId: string; name: string; timeFactor: number; allowText: boolean }) {
  const [open, setOpen] = useState(false);
  const [timeFactor, setTimeFactor] = useState(initialFactor);
  const [allowText, setAllowText] = useState(initialAllow);
  const [result, dispatch, pending] = useActionState<AdjustInviteResult | null, FormData>(adjustInvite, null);
  const id = `adj-${candidateId}`;

  // Opening moves focus to the first control; the form is new on the page.
  useEffect(() => {
    if (open) document.getElementById(`${id}-time`)?.focus();
  }, [open, id]);

  const adjusted = timeFactor !== 100 || allowText;
  return (
    <div className="mt-1">
      <div className="flex flex-wrap items-center gap-2">
        {adjusted && (
          <>
            {timeFactor !== 100 && <StatusChip status="adjustment" label={`Extra time ${timeFactorLabel(timeFactor)}`} />}
            {allowText && <span className="text-caption text-ink-2">Typed answers allowed</span>}
          </>
        )}
        <Button id={`${id}-toggle`} type="button" size="sm" variant="quiet" aria-expanded={open} aria-controls={id} aria-label={`Adjust ${name}'s interview`} onClick={() => setOpen((o) => !o)}>
          Adjust
        </Button>
      </div>
      <div id={id} hidden={!open}>
        {open && (
          <form action={dispatch} className="mt-3 max-w-md space-y-4 rounded-control border border-rule p-4">
            <input type="hidden" name="candidateId" value={candidateId} />
            <AdjustmentFields idPrefix={id} timeFactor={timeFactor} allowText={allowText} onTimeFactor={setTimeFactor} onAllowText={setAllowText} formName />
            {result && !result.ok && <FieldError live>{result.error}</FieldError>}
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="sm" loading={pending}>
                {pending ? "Saving…" : "Save adjustment"}
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setOpen(false);
                  document.getElementById(`${id}-toggle`)?.focus();
                }}
              >
                Close
              </Button>
            </div>
          </form>
        )}
      </div>
      <p role="status" className="mt-1 text-caption text-ink-2">
        {result?.ok && (
          <span className="inline-flex flex-wrap items-center gap-x-1.5">
            <Icon name="check" size={14} />
            {result.message}
            {result.calendarNeedsResend && " The calendar invitation still shows the old length; send a new one."}
          </span>
        )}
      </p>
    </div>
  );
}
