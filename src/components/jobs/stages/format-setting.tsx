"use client";

import { useState, useTransition } from "react";
import { saveJobStages } from "@/app/dashboard/stages/actions";
import { Button } from "@/components/ui/button";
import { FieldError, Help } from "@/components/ui/field";
import { SaveStatus } from "@/components/ui/save-status";
import { Segmented } from "@/components/ui/segmented";
import type { StageDef, StageMode } from "@/lib/stages/types";
import { asMode, MODE_OPTIONS, stageHeading, stageKindLine } from "./stage-plan";

/**
 * The job's default format for NEW invitations ("Interview format" in Job settings). People already invited keep the format they were
 * invited with, and the stage plan stays locked with the guide: only the mode is saved. Explicit Save, like Review mode.
 * A job with no stages has nothing to choose, so it says how to get some instead.
 */
export function FormatSetting({ jobId, mode: saved, stages }: { jobId: string; mode: StageMode; stages: StageDef[] | null }) {
  const [mode, setMode] = useState<StageMode>(saved);
  const [current, setCurrent] = useState<StageMode>(saved);
  const [state, setState] = useState<{ s: "idle" | "saving" | "saved" | "error"; at?: string; text?: string }>({ s: "idle" });
  const [pending, startTransition] = useTransition();
  const unchanged = mode === current;

  if (!stages || stages.length < 2) {
    return (
      <div className="space-y-2">
        <p className="text-body">All in one interview. Every round runs in one sitting.</p>
        <p className="text-caption text-ink-2">To run the rounds as stages, use “Duplicate job” and group the rounds in the copy: the guide is locked once it is published.</p>
      </div>
    );
  }

  const save = () =>
    startTransition(async () => {
      setState({ s: "saving" });
      try {
        // Mode only: the plan is sent back as it is stored, so nothing about the stages changes.
        const r = await saveJobStages(jobId, mode, stages);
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
        name="interviewFormat"
        legend="Interview format"
        variant="cards"
        value={mode}
        onChange={(v) => setMode(asMode(v))}
        options={MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label, description: o.description }))}
      />
      <p className="text-caption max-w-prose text-ink-2">New invitations start with this format. People already invited keep the format they were invited with. You can also change it for one invitation.</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" loading={pending} disabled={unchanged} describedBy={unchanged ? "format-why" : undefined} onClick={save}>
          {pending ? "Saving…" : "Save format"}
        </Button>
        <SaveStatus state={state.s === "error" ? "idle" : state.s} at={state.at} />
      </div>
      {unchanged && <Help id="format-why">Pick another format to change it.</Help>}
      {state.s === "error" && <FieldError live>{state.text}</FieldError>}
      <details className="ui-disclosure">
        <summary className="text-caption">Stages (locked with the guide)</summary>
        <ol className="text-caption mt-2 space-y-1 text-ink-2">
          {stages.map((s, i) => (
            <li key={s.id}>
              {stageHeading(i + 1, stages.length, s.title)} · {stageKindLine(s)}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}
