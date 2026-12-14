"use client";

import { useEffect, useState } from "react";
import { Button, LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { ListRow } from "@/components/ui/list-row";
import { StageTrack, stageTrack } from "@/components/ui/stage-track";
import { StatusChip } from "@/components/ui/status-chip";
import type { PipelineRow } from "@/lib/stages/types";
import { countFor, currentStage, filterRows, orderRows, rowAction, rowChip, rowLabel, waitingLine, type PipelineFilter, type RowAction } from "./pipeline-row";
import { NewLinkDialog, RescheduleDialog, SendLinkDialog } from "./stage-dialogs";

/** Rows shown before "Show more". */
const PREVIEW = 10;

const FILTERS: { id: PipelineFilter; label: string }[] = [
  { id: "all", label: "Everyone" },
  { id: "you", label: "Needs you" },
  { id: "candidates", label: "Waiting on candidates" },
];

/**
 * Who is where, and who we wait on, for a job with stages. One row per application: name, email, where they are on the track, one
 * waiting line, at most one chip and ONE button taken from the server's `nextAction`. "Review" and "Decide" open the candidate page; "Send
 * link" and "Reschedule" open a sheet. The pipeline never advances, holds or rejects anyone: that is a click on the candidate page.
 */
export function PipelineList({ rows }: { rows: PipelineRow[] }) {
  const [filter, setFilter] = useState<PipelineFilter>("all");
  const [all, setAll] = useState(false);
  const [tz, setTz] = useState("UTC");
  const [now, setNow] = useState(() => Date.now());
  const [dialog, setDialog] = useState<{ kind: "send" | "regenerate" | "reschedule"; row: PipelineRow; action: RowAction } | null>(null);

  // Times are shown in the reader's own zone; the server can only render UTC, so the browser swaps its zone in after load.
  useEffect(() => {
    setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    setNow(Date.now());
  }, []);

  if (rows.length === 0) return <EmptyState title="No candidates yet.">Use “Invite” to create the first link.</EmptyState>;

  const filtered = filterRows(orderRows(rows), filter);
  const shown = all ? filtered : filtered.slice(0, PREVIEW);
  const cur = dialog ? currentStage(dialog.row) : null;

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Button key={f.id} type="button" size="sm" variant={filter === f.id ? "primary" : "default"} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label}
            {f.id !== "all" && <span className="num"> ({countFor(rows, f.id)})</span>}
          </Button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <p className="text-body text-ink-2">No one here right now.</p>
      ) : (
        <ul className="ui-divide">
          {shown.map((row) => {
            const line = waitingLine(row, now, tz);
            const action = rowAction(row);
            const chip = rowChip(row);
            const track = stageTrack(row.stages);
            return (
              <ListRow
                key={row.applicationId}
                href={(currentStage(row)?.candidateId ?? row.stages[0]?.candidateId) ? `/dashboard/candidates/${currentStage(row)?.candidateId ?? row.stages[0]!.candidateId}` : undefined}
                ariaLabel={rowLabel(row, line, action)}
                primary={row.name}
                secondary={
                  <span className="flex flex-col gap-1">
                    <span>{row.email}</span>
                    {row.stages.length > 1 && <StageTrack stages={track.stages} label={track.label} />}
                    {line && (
                      <span className={line.stalled ? "inline-flex items-center gap-1 font-medium text-attn" : "inline-flex items-center gap-1"}>
                        <Icon name={line.icon} size={14} />
                        {line.text}
                      </span>
                    )}
                  </span>
                }
                meta={chip ? <StatusChip status={chip} /> : undefined}
                actions={
                  action ? (
                    action.kind === "link" ? (
                      <LinkButton href={action.href!} variant={action.primary ? "primary" : "default"} aria-label={`${action.label} ${row.name}`}>
                        {action.label}
                      </LinkButton>
                    ) : (
                      <Button type="button" variant={action.primary ? "primary" : "default"} aria-label={`${action.label} ${row.name}`} onClick={() => setDialog({ kind: action.kind === "send" ? "send" : action.kind === "regenerate" ? "regenerate" : "reschedule", row, action })}>
                        {action.label}
                      </Button>
                    )
                  ) : undefined
                }
              />
            );
          })}
        </ul>
      )}

      {filtered.length > shown.length && (
        <p>
          <Button type="button" size="sm" variant="quiet" onClick={() => setAll(true)}>
            Show {filtered.length - shown.length} more
          </Button>
        </p>
      )}

      <NewLinkDialog open={dialog?.kind === "regenerate"} onClose={() => setDialog(null)} candidateId={dialog?.action.candidateId ?? ""} name={dialog?.row.name ?? ""} />
      <SendLinkDialog open={dialog?.kind === "send"} onClose={() => setDialog(null)} candidateId={dialog?.action.candidateId ?? ""} name={dialog?.row.name ?? ""} />
      <RescheduleDialog
        open={dialog?.kind === "reschedule"}
        onClose={() => setDialog(null)}
        candidateId={dialog?.action.candidateId ?? ""}
        name={dialog?.row.name ?? ""}
        stageN={cur?.n ?? 1}
        window={cur?.dateWindow}
      />
    </div>
  );
}
