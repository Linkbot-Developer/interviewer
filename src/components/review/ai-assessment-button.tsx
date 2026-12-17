"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { requestAssessment, type AssessmentAnswer } from "@/app/dashboard/candidates/[id]/actions";
import { Button, type ButtonVariant } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";

/**
 * open: a stored assessment; opening it is a page load, never a model call.
 * generate: none is stored; ask for one, wait while it is written, then open it.
 * regenerate: replace the stored one.
 * hide: close it again.
 */
export type AiAssessmentAction = "open" | "generate" | "regenerate" | "hide";

const BUSY: Record<AiAssessmentAction, string> = { open: "Opening…", generate: "Preparing…", regenerate: "Regenerating…", hide: "Hiding…" };
const POLL_MS = 3_000;
/** Longer than a claim lasts (REPORT_CLAIM_MS): by then another run has finished, or its claim has passed to us. */
const WAIT_MS = 7 * 60 * 1000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The address of this page with the AI assessment open or closed. Other parameters stay; a one-time "note saved" flag goes. */
function withAi(open: boolean): string {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set("ai", "1");
  else url.searchParams.delete("ai");
  url.searchParams.delete("noted");
  url.hash = "";
  return url.pathname + url.search;
}

/** The AI assessment's one control. A refusal or a wait that runs out is said in words under the button. */
export function AiAssessmentButton({ candidateId, action, label, variant = "default" }: { candidateId: string; action: AiAssessmentAction; label: string; variant?: ButtonVariant }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const ask = async (regenerate: boolean): Promise<AssessmentAnswer | null> => {
    const until = Date.now() + WAIT_MS;
    let answer = await requestAssessment(candidateId, regenerate);
    // Another reviewer's run holds the claim: wait for it instead of starting a second one. A repeat ask never regenerates again.
    while (answer.state === "pending" && Date.now() < until) {
      await sleep(POLL_MS);
      answer = await requestAssessment(candidateId);
    }
    return answer.state === "pending" ? null : answer;
  };

  const run = () =>
    startTransition(async () => {
      setError(null);
      if (action === "open" || action === "hide") return router.replace(withAi(action === "open"), { scroll: false });
      try {
        const answer = await ask(action === "regenerate");
        if (answer === null) return setError("It is still being prepared. Reload the page in a minute.");
        if (answer.state === "refused") return setError(answer.error);
        // Ready: show it. Failed: the page shows the reason and Try again, and keeps the last assessment if there is one.
        const open = withAi(true);
        if (answer.state === "ready" && action === "generate" && open !== window.location.pathname + window.location.search) router.replace(open, { scroll: false });
        else router.refresh();
      } catch {
        setError("Could not reach the server. Check your connection and try again.");
      }
    });

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <Button type="button" variant={variant} size="sm" loading={pending} onClick={run}>
        {pending ? BUSY[action] : label}
      </Button>
      {error && <FieldError live>{error}</FieldError>}
    </div>
  );
}
