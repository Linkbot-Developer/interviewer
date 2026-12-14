"use client";

import { useEffect, useRef, useState } from "react";
import { AiInviteRows } from "@/components/jobs/ai-invite-rows";
import { CreatedLink, type CreatedLinkData } from "@/components/jobs/created-link";
import { HumanInviteForm } from "@/components/jobs/human-invite-form";
import { Note } from "@/components/ui/note";
import { Segmented } from "@/components/ui/segmented";
import { FormatChoice, GatedInvite } from "@/components/jobs/stages/stage-invite";
import { StageSchedule } from "@/components/jobs/stages/stage-schedule";
import type { StageDef, StageMode } from "@/lib/stages/types";

type Kind = "ai" | "meeting";

/**
 * Two steps: what kind of interview, then who. AI interviews take several people at once; a human-led one
 * takes one person (its time and meeting link are that person's). Links made in this visit are listed below
 * the form, because a link is stored only as a hash and cannot be shown again.
 */
export function InvitePanel({
  jobId,
  calendarLabel = null,
  calendarPerson = null,
  meetingProviders = [],
  stageJob,
  idempotencyKey = "",
  onUncopiedChange,
  closeWarning = false,
}: {
  /** Tells the dialog how many links made here have not been copied, so it can warn before closing. */
  onUncopiedChange?: (uncopied: number) => void;
  /** True after the person tried to close with links not copied. */
  closeWarning?: boolean;
  /** Present only for a job with stages: its default format, its stages, and the agency's zone when known. */
  stageJob?: { mode: StageMode; stages: StageDef[]; agencyTz?: string };
  /** One per dialog open; a staged invitation sent twice with it is one application. */
  idempotencyKey?: string;
  jobId: string;
  /** Connected calendar, if any. */
  calendarLabel?: string | null;
  /** Who is signed in to the calendar on this device (Lark only), and where to sign in. */
  calendarPerson?: { name: string | null; connectHref: string } | null;
  /** Platforms enabled for human-led interviews. */
  meetingProviders?: { id: string; label: string; refHint: string }[];
}) {
  const [kind, setKind] = useState<Kind>("ai");
  const [fmt, setFmt] = useState<StageMode>(stageJob?.mode ?? "combined");
  const [created, setCreated] = useState<CreatedLinkData[]>([]);
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null);
  const [said, setSaid] = useState("");
  const [copied, setCopied] = useState<ReadonlySet<string>>(new Set());
  const ready = useRef<HTMLElement>(null);
  const uncopied = created.filter((c) => !copied.has(c.link)).length;
  useEffect(() => onUncopiedChange?.(uncopied), [uncopied, onUncopiedChange]);

  // A new link is the point of the visit: bring it into view and put the keyboard on its Copy button.
  const seen = useRef(0);
  useEffect(() => {
    if (created.length > seen.current) {
      ready.current?.scrollIntoView({ block: "start", behavior: "smooth" });
      ready.current?.querySelector("button")?.focus({ preventScroll: true });
    }
    seen.current = created.length;
  }, [created.length]);
  useEffect(() => {
    if (closeWarning) ready.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [closeWarning]);

  const onCreated = (items: CreatedLinkData[], b: { done: number; total: number }) => {
    setCreated((c) => [...items, ...c]);
    setBatch(b);
    if (kind === "meeting" && items[0]) setSaid(`Link created for ${items[0].name}.`);
  };

  // A job with stages offers a format for this invitation (its default, or another). Scheduled and gated have their own forms;
  // "all in one interview" is today's form below. A job without stages never reaches this branch.
  const staged = stageJob && fmt !== "combined" ? stageJob : null;

  return (
    <div className="space-y-6">
      {created.length > 0 && (
        <section ref={ready} aria-labelledby="created-h" className="space-y-3 rounded-card border-2 border-accent-fill p-4">
          <h3 id="created-h" className="text-callout">
            {created.length === 1 ? "Link ready. Copy it now." : `${created.length} links ready. Copy them now.`}
            {batch && batch.total > 1 && <span className="num font-normal text-ink-3"> ({batch.done} of {batch.total} created)</span>}
          </h3>
          <p className="text-body text-ink-2">This app does not email candidates. Send each person their own link yourself. A link can be shown only once.</p>
          {closeWarning && uncopied > 0 && (
            <Note tier="attention" role="alert">
              You have not copied {uncopied === 1 ? "a link" : `${uncopied} links`} yet. Copy {uncopied === 1 ? "it" : "them"}, or close again to leave without {uncopied === 1 ? "it" : "them"}.
            </Note>
          )}
          <ul className="divide-y divide-rule">
            {created.map((c) => (
              <CreatedLink key={c.link} item={c} id={`link-${c.link.slice(-12)}`} onCopied={() => setCopied((s) => new Set(s).add(c.link))} />
            ))}
          </ul>
        </section>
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

      {!staged && (kind === "ai" ? <AiInviteRows jobId={jobId} onCreated={onCreated} calendarLabel={calendarLabel} calendarPerson={calendarPerson} /> : <HumanInviteForm jobId={jobId} calendarLabel={calendarLabel} meetingProviders={meetingProviders} onCreated={onCreated} />)}
      <p role="status" className="sr-only">
        {said}
      </p>

    </div>
  );
}
