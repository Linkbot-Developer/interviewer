"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { requestAssessment, type AssessmentAnswer } from "@/app/dashboard/candidates/[id]/actions";
import { Button, type ButtonVariant } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { sleep } from "@/lib/sleep";

type AiAssessmentAction = "open" | "generate" | "regenerate" | "hide";

const BUSY: Record<AiAssessmentAction, string> = { open: "Opening…", generate: "Preparing…", regenerate: "Regenerating…", hide: "Hiding…" };
const POLL_MS = 3_000;
const WAIT_MS = 7 * 60 * 1000;

/** This page's address with the AI assessment open or closed, without the one-time "noted" flag or a hash. */
function withAi(open: boolean): string {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set("ai", "1");
  else url.searchParams.delete("ai");
  url.searchParams.delete("noted");
  url.hash = "";
  return url.pathname + url.search;
}

/** Opens, hides, generates or regenerates the AI assessment, and says a refusal or a timeout under the button. */
export function AiAssessmentButton({ candidateId, action, label, variant = "default" }: { candidateId: string; action: AiAssessmentAction; label: string; variant?: ButtonVariant }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const ask = async (regenerate: boolean): Promise<AssessmentAnswer | null> => {
    const until = Date.now() + WAIT_MS;
    let answer = await requestAssessment(candidateId, regenerate);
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
