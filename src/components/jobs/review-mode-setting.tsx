"use client";

import { useState, useTransition } from "react";
import { setReviewMode } from "@/app/dashboard/review/actions";
import { Button } from "@/components/ui/button";
import { FieldError, Help } from "@/components/ui/field";
import { SaveStatus } from "@/components/ui/save-status";
import { Segmented } from "@/components/ui/segmented";

type Mode = "rate_first" | "assisted";

/**
 * Administrators only (the server checks too). Rate first: each reviewer sees the AI's assessment once they have scored
 * every competency; Assisted: from the start. A change is explicit (Save), because it changes what every reviewer of this job sees.
 */
export function ReviewModeSetting({ jobId, mode: saved }: { jobId: string; mode: Mode }) {
  const [mode, setMode] = useState<Mode>(saved);
  const [current, setCurrent] = useState<Mode>(saved);
  const [state, setState] = useState<{ s: "idle" | "saving" | "saved" | "error"; at?: string; text?: string }>({ s: "idle" });
  const [pending, startTransition] = useTransition();
  const unchanged = mode === current;

  const save = () =>
    startTransition(async () => {
      setState({ s: "saving" });
      try {
        const r = await setReviewMode(jobId, mode);
        if (r.ok) {
          setCurrent(mode);
          setState({ s: "saved", at: new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) });
        } else setState({ s: "error", text: r.error ?? "Could not save." });
      } catch {
        setState({ s: "error", text: "Could not save. Check your connection and try again." });
      }
    });

  return (
    <div className="space-y-3">
      <Segmented
        name="reviewMode"
        legend="Review mode"
        variant="cards"
        value={mode}
        onChange={(v) => setMode(v === "assisted" ? "assisted" : "rate_first")}
        options={[
          { value: "rate_first", label: "Rate first", description: "Reviewers score every competency themselves first. Then the AI's assessment opens: its fit, summary and scores." },
          { value: "assisted", label: "Assisted", description: "Reviewers see the AI's assessment from the start, beside the evidence and their own scores." },
        ]}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" loading={pending} disabled={unchanged} describedBy={unchanged ? "review-mode-why" : undefined} onClick={save}>
          {pending ? "Saving…" : "Save review mode"}
        </Button>
        <SaveStatus state={state.s === "error" ? "idle" : state.s} at={state.at} />
      </div>
      {unchanged && <Help id="review-mode-why">Pick the other mode to change it.</Help>}
      {/* A refusal (not an administrator, the job is gone) is shown in full, next to the control, and stays until the next try. */}
      {state.s === "error" && <FieldError live>{state.text}</FieldError>}
    </div>
  );
}
