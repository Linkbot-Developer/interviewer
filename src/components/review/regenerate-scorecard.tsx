"use client";

import { useState, useTransition } from "react";
import { regenerateReport } from "@/app/dashboard/actions";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";

/** Generate, regenerate or retry the scorecard. The action may refuse (for example while one is already being made); say so in words. */
export function RegenerateScorecard({ candidateId, label }: { candidateId: string; label: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const run = () =>
    startTransition(async () => {
      setError(null);
      try {
        const result = await regenerateReport(candidateId);
        if (result && result.ok === false) setError(result.error);
      } catch {
        setError("Could not start the scorecard. Check your connection and try again.");
      }
    });
  return (
    <div className="flex flex-col items-end gap-1">
      <Button type="button" variant="quiet" loading={pending} onClick={run}>
        {label}
      </Button>
      {error && <FieldError live>{error}</FieldError>}
    </div>
  );
}
