"use client";

import { useState, useTransition } from "react";
import { setRecordSession } from "@/app/dashboard/jobs/recording-actions";
import { Button } from "@/components/ui/button";
import { FieldError, Help } from "@/components/ui/field";
import { SaveStatus } from "@/components/ui/save-status";
import { Segmented } from "@/components/ui/segmented";

/**
 * Administrators only (the server checks too). Off by default. When on, AI interviews of this job are recorded (camera and
 * both voices) for candidates who join from then on, and the candidate notice says so before they agree.
 */
export function RecordingSetting({ jobId, on: saved, ready, missing }: { jobId: string; on: boolean; ready: boolean; missing: string[] }) {
  const [on, setOn] = useState(saved);
  const [current, setCurrent] = useState(saved);
  const [state, setState] = useState<{ s: "idle" | "saving" | "saved" | "error"; at?: string; text?: string }>({ s: "idle" });
  const [pending, startTransition] = useTransition();
  const unchanged = on === current;
  // Turning it off is always possible; turning it on only when the server is ready.
  const blocked = on && !current && !ready;

  const save = () =>
    startTransition(async () => {
      setState({ s: "saving" });
      try {
        const r = await setRecordSession(jobId, on);
        if (r.ok) {
          setCurrent(on);
          setState({ s: "saved", at: new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) });
        } else setState({ s: "error", text: r.error ?? "Could not save." });
      } catch {
        setState({ s: "error", text: "Could not save. Check your connection and try again." });
      }
    });

  return (
    <div className="space-y-3">
      <Segmented
        name="recordSession"
        legend="Interview recording"
        variant="cards"
        value={on ? "on" : "off"}
        onChange={(v) => setOn(v === "on")}
        options={[
          { value: "off", label: "Off", description: "Only the transcript is kept. No video or audio is stored." },
          {
            value: "on",
            label: "Record",
            description: "The candidate's camera and both voices are recorded, kept as long as the transcript, and shown beside it. Candidates are told before they agree.",
          },
        ]}
      />
      {!ready && !current && <Help id="recording-why">Not available yet: {missing.join("; ")}.</Help>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" loading={pending} disabled={unchanged || blocked} describedBy={!ready && !current ? "recording-why" : undefined} onClick={save}>
          {pending ? "Saving…" : "Save recording setting"}
        </Button>
        <SaveStatus state={state.s === "error" ? "idle" : state.s} at={state.at} />
      </div>
      {current && <Help>Applies to candidates who join from now on. Anyone who already joined keeps what they agreed to.</Help>}
      {state.s === "error" && <FieldError live>{state.text}</FieldError>}
    </div>
  );
}
