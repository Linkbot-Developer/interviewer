"use client";

import { useEffect, useRef, useState } from "react";
import { AiInviteRows } from "@/components/jobs/ai-invite-rows";
import type { CreatedLinkData } from "@/components/jobs/created-link";
import type { CalendarPerson } from "@/components/jobs/calendar-person-line";
import { HumanInviteForm, type MeetingProviderOption } from "@/components/jobs/human-invite-form";
import { InviteResult, type InviteBatch as Batch } from "@/components/jobs/invite-result";
import { Segmented } from "@/components/ui/segmented";
import { FormatChoice, GatedInvite } from "@/components/jobs/stages/stage-invite";
import { StageSchedule } from "@/components/jobs/stages/stage-schedule";
import type { StageDef, StageMode } from "@/lib/stages/types";

type Kind = "ai" | "meeting";

/** Two steps: the invite form, then the result step listing every link made in this visit. */
export function InvitePanel({
  jobId,
  calendarLabel = null,
  calendarPerson = null,
  meetingProviders = [],
  stageJob,
  idempotencyKey = "",
  onUncopiedChange,
  closeWarning = false,
  onDone,
}: {
  jobId: string;
  calendarLabel?: string | null;
  calendarPerson?: CalendarPerson | null;
  meetingProviders?: MeetingProviderOption[];
  stageJob?: { mode: StageMode; stages: StageDef[]; agencyTz?: string };
  idempotencyKey?: string;
  onUncopiedChange?: (uncopied: number) => void;
  closeWarning?: boolean;
  onDone?: () => void;
}) {
  const [kind, setKind] = useState<Kind>("ai");
  const [fmt, setFmt] = useState<StageMode>(stageJob?.mode ?? "combined");
  const [created, setCreated] = useState<CreatedLinkData[]>([]);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [step, setStep] = useState<"form" | "result">("form");
  const [said, setSaid] = useState("");
  const [copied, setCopied] = useState<ReadonlySet<string>>(new Set());
  const result = useRef<HTMLDivElement>(null);
  const uncopied = created.filter((c) => !copied.has(c.link)).length;
  useEffect(() => onUncopiedChange?.(uncopied), [uncopied, onUncopiedChange]);

  useEffect(() => {
    if (step === "result") result.current?.querySelector<HTMLElement>("#created-h")?.focus();
  }, [step, created.length]);
  useEffect(() => {
    if (closeWarning && uncopied > 0) setStep("result");
  }, [closeWarning, uncopied]);

  const onCreated = (items: CreatedLinkData[], b: Batch) => {
    setCreated((c) => [...items, ...c]);
    setBatch(b);
    if (items.length > 0) setStep("result");
    if (kind === "meeting" && items[0]) setSaid(`Link created for ${items[0].name}.`);
  };

  const staged = stageJob && fmt !== "combined" ? stageJob : null;

  return (
    <>
      <div ref={result} hidden={step !== "result"}>
        {created.length > 0 && (
          <InviteResult
            created={created}
            batch={batch}
            uncopied={uncopied}
            closeWarning={closeWarning}
            onCopied={(link) => setCopied((s) => new Set(s).add(link))}
            onMore={() => {
              setBatch(null);
              setStep("form");
            }}
            onDone={() => onDone?.()}
          />
        )}
      </div>
      <div hidden={step !== "form"} className="space-y-6">
        {created.length > 0 && (
          <p className="text-caption text-ink-2">
            {created.length === 1 ? "1 link" : `${created.length} links`} made in this visit.{" "}
            <button type="button" className="underline underline-offset-4" onClick={() => setStep("result")}>
              Show {created.length === 1 ? "it" : "them"}
            </button>
          </p>
        )}
        {stageJob && <FormatChoice jobMode={stageJob.mode} mode={fmt} onChange={setFmt} />}
        {staged && fmt === "scheduled" && <StageSchedule jobId={jobId} stages={staged.stages} agencyTz={staged.agencyTz} idempotencyKey={idempotencyKey} onCreated={onCreated} />}
        {staged && fmt === "gated" && <GatedInvite jobId={jobId} stages={staged.stages} idempotencyKey={idempotencyKey} onCreated={onCreated} />}
        {!staged && meetingProviders.length > 0 && (
          <Segmented
            name="kind"
            legend="Interview type"
            variant="cards"
            value={kind}
            onChange={(v) => setKind(v === "meeting" ? "meeting" : "ai")}
            options={[
              { value: "ai", label: "AI interview", description: "Anna, in the browser" },
              { value: "meeting", label: "Human-led", description: "Your own meeting" },
            ]}
          />
        )}

        {!staged && (kind === "ai" ? <AiInviteRows jobId={jobId} onCreated={onCreated} /> : <HumanInviteForm jobId={jobId} calendarLabel={calendarLabel} calendarPerson={calendarPerson} meetingProviders={meetingProviders} onCreated={onCreated} />)}
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>
    </>
  );
}
