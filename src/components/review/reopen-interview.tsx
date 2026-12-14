"use client";

import { useState, useTransition } from "react";
import { reopenInterviewAction, type InviteResult } from "@/app/dashboard/actions";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { FieldError } from "@/components/ui/field";
import { LinkBox } from "./link-box";

/**
 * Reopens an interview that was cut short and shows the new link. Reopening replaces the candidate's
 * session and removes the current scorecard, so it asks first and says so. Moved here from invite-panel.tsx.
 */
export function ReopenInterview({ candidateId }: { candidateId: string }) {
  const [result, setResult] = useState<InviteResult | null>(null);
  const [pending, startTransition] = useTransition();
  if (result?.ok) return <LinkBox result={result} />;
  return (
    <>
      <ConfirmAction
        label="Reopen interview"
        confirmLabel="Reopen and create link"
        tone="default"
        question="Reopen this interview?"
        consequence="The candidate gets a new link and the old one stops working. The current scorecard is removed. Their answers so far are kept."
        pending={pending}
        onConfirm={() =>
          new Promise<void>((resolve) =>
            startTransition(async () => {
              try {
                setResult(await reopenInterviewAction(candidateId));
              } catch {
                setResult({ ok: false, error: "The interview could not be reopened. Check your connection and try again." });
              }
              resolve();
            }),
          )
        }
      />
      {result && !result.ok && <FieldError live>{result.error}</FieldError>}
    </>
  );
}
