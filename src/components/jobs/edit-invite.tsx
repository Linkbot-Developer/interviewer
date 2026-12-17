"use client";

import { useActionState, useState } from "react";
import { adjustInvite, updateInvitee, withdrawInvite, type AdjustInviteResult, type UpdateInviteeResult } from "@/app/dashboard/invites/actions";
import { LinkBox } from "@/components/review/link-box";
import { RegenerateLink } from "@/components/review/regenerate-link";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { DialogSheet } from "@/components/ui/dialog-sheet";
import { Field, FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { AdjustmentFields } from "./adjustment-fields";
import { TimingEditor, draftFrom, type StoredTiming } from "./timing-fields";

function Saved({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-start gap-1.5">
      <Icon name="check" size={14} />
      {children}
    </span>
  );
}

/**
 * "Edit" for an invite nobody has used: one dialog with the person's settings, one level below the row. Name and email; extra time
 * (AI interviews, when `timeFactor` is given); a new link; then withdraw, the destructive action, last. The server refuses each change
 * once the interview has started.
 */
export function EditInvite({ candidateId, name, email, timeFactor: initialFactor, timing }: { candidateId: string; name: string; email: string; timeFactor?: number; /** Present while the interview's timing and link expiry can change. */ timing?: StoredTiming | null }) {
  const [open, setOpen] = useState(false);
  const [result, dispatch, pending] = useActionState<UpdateInviteeResult | null, FormData>(updateInvitee, null);
  const [timeFactor, setTimeFactor] = useState(initialFactor ?? 100);
  const [adjusted, adjust, adjusting] = useActionState<AdjustInviteResult | null, FormData>(adjustInvite, null);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const id = `edit-${candidateId}`;
  const withdraw = async () => {
    try {
      const r = await withdrawInvite(candidateId);
      if (r.ok) {
        setSaid(r.message);
        setOpen(false);
      } else setWithdrawError(r.error);
    } catch {
      setWithdrawError("The invite could not be withdrawn. Check your connection and try again.");
    }
  };
  return (
    <>
      <Button type="button" size="sm" variant="quiet" aria-label={`Edit ${name}'s invite`} onClick={() => setOpen(true)}>
        Edit
      </Button>
      <DialogSheet open={open} onClose={() => setOpen(false)} title={`Edit ${name}'s invite`} description="These settings can change until the candidate opens the link.">
        <div className="space-y-6">
          <form action={dispatch} className="flex flex-col gap-4" aria-labelledby={`${id}-who`}>
            <h3 id={`${id}-who`} className="text-callout">
              Name and email
            </h3>
            <input type="hidden" name="candidateId" value={candidateId} />
            <Field id={`${id}-name`} name="name" label="Name" required maxLength={120} defaultValue={name} autoComplete="off" />
            <Field id={`${id}-email`} name="email" type="email" label="Email" required maxLength={200} defaultValue={email} autoComplete="off" help="A new email gets a new link, and the old link stops working." />
            {result && !result.ok && <FieldError live>{result.error}</FieldError>}
            <div>
              <Button variant="primary" loading={pending}>
                {pending ? "Saving…" : "Save name and email"}
              </Button>
            </div>
            <div role="status" className="text-caption text-ink-2">
              {result?.ok && (
                <>
                  <Saved>{result.message}</Saved>
                  {result.link && <LinkBox result={result.link} />}
                </>
              )}
            </div>
          </form>

          {initialFactor !== undefined && (
            <form action={adjust} className="flex flex-col gap-4 border-t border-rule pt-4" aria-labelledby={`${id}-time-h`}>
              <h3 id={`${id}-time-h`} className="text-callout">
                Extra time
              </h3>
              <input type="hidden" name="candidateId" value={candidateId} />
              <AdjustmentFields idPrefix={id} timeFactor={timeFactor} onTimeFactor={setTimeFactor} />
              {adjusted && !adjusted.ok && <FieldError live>{adjusted.error}</FieldError>}
              <div>
                <Button loading={adjusting}>{adjusting ? "Saving…" : "Save extra time"}</Button>
              </div>
              <p role="status" className="text-caption text-ink-2">
                {adjusted?.ok && (
                  <Saved>
                    {adjusted.message}
                    {adjusted.calendarNeedsResend && " The calendar invitation still shows the old length; send a new one."}
                  </Saved>
                )}
              </p>
            </form>
          )}

          {timing && (
            <section className="border-t border-rule pt-4" aria-labelledby={`${id}-when-h`}>
              <h3 id={`${id}-when-h`} className="text-callout">
                When they interview
              </h3>
              <div className="mt-3">
                <TimingEditor candidateId={candidateId} initial={draftFrom(timing)} />
              </div>
            </section>
          )}

          <section className="border-t border-rule pt-4" aria-labelledby={`${id}-link-h`}>
            <h3 id={`${id}-link-h`} className="text-callout">
              Link
            </h3>
            <p className="text-caption mt-1 mb-3 text-ink-2">A lost or expired link can be replaced. The old one then stops working.</p>
            <RegenerateLink candidateId={candidateId} />
          </section>

          <section className="border-t border-rule pt-4" aria-labelledby={`${id}-withdraw-h`}>
            <h3 id={`${id}-withdraw-h`} className="text-callout">
              Withdraw invite
            </h3>
            <p className="text-caption mt-1 text-ink-2">For someone who should no longer be interviewed. Their link stops working.</p>
            <div className="mt-3">
              <ConfirmAction
                label="Withdraw invite"
                confirmLabel="Withdraw and delete details"
                question={`Withdraw ${name}'s invite?`}
                consequence="The link stops working, and the name, email and any calendar invitation are deleted. A record that the invite existed and the audit entries stay, under a pseudonym. This cannot be undone."
                onConfirm={withdraw}
              />
            </div>
            {withdrawError && <FieldError live>{withdrawError}</FieldError>}
          </section>
        </div>
      </DialogSheet>
      <p role="status" className="sr-only">
        {said}
      </p>
    </>
  );
}
