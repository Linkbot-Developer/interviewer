"use client";

import { useState, useTransition } from "react";
import { regenerateInviteAction, type InviteResult } from "@/app/dashboard/actions";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { LinkBox } from "./link-box";

/** "New link" for an invite that is unused or expired. Moved here from invite-panel.tsx; same action, same behaviour. */
export function RegenerateLink({ candidateId }: { candidateId: string }) {
  const [result, setResult] = useState<InviteResult | null>(null);
  const [pending, startTransition] = useTransition();
  const run = () =>
    startTransition(async () => {
      try {
        setResult(await regenerateInviteAction(candidateId));
      } catch {
        setResult({ ok: false, error: "The link could not be made. Check your connection and try again." });
      }
    });
  return (
    <>
      <Button type="button" size="sm" loading={pending} onClick={run}>
        {pending ? "Creating…" : "Get new link"}
      </Button>
      {result && !result.ok && <FieldError live>{result.error}</FieldError>}
      {result?.ok && <LinkBox result={result} />}
    </>
  );
}
