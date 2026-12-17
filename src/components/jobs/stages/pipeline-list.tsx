"use client";

import { useEffect, useState } from "react";
import { Button, LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { ListRow } from "@/components/ui/list-row";
import { StageTrack, stageTrack } from "@/components/ui/stage-track";
import { StatusChip } from "@/components/ui/status-chip";
import type { PipelineRow } from "@/lib/stages/types";
import { currentStage, filterRows, orderRows, rowAction, rowChip, rowLabel, waitingLine, type PipelineFilter, type RowAction } from "./pipeline-row";
import { NewLinkDialog, RescheduleDialog, SendLinkDialog } from "./stage-dialogs";

const PREVIEW_ROWS = 10;

const FILTERS: { id: PipelineFilter; label: string }[] = [
  { id: "all", label: "Everyone" },
  { id: "you", label: "Needs you" },
  { id: "candidates", label: "Waiting on candidates" },
];

/** One row per application of a job with stages: where they are on the track, who we wait on, and one action. */
export function PipelineList({ rows }: { rows: PipelineRow[] }) {
  const [filter, setFilter] = useState<PipelineFilter>("all");
  const [all, setAll] = useState(false);
  const [tz, setTz] = useState("UTC");
  const [now, setNow] = useState(() => Date.now());
  const [dialog, setDialog] = useState<{ row: PipelineRow; action: RowAction } | null>(null);

  useEffect(() => {
    setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    setNow(Date.now());
  }, []);

  if (rows.length === 0) return <EmptyState title="No candidates yet.">Use “Invite” to create the first link.</EmptyState>;

  const filtered = filterRows(orderRows(rows), filter);
  const shown = all ? filtered : filtered.slice(0, PREVIEW_ROWS);
  const cur = dialog ? currentStage(dialog.row) : null;
  const close = () => setDialog(null);
  const dialogKind = dialog?.action.kind;
  const dialogCandidate = dialog?.action.candidateId ?? "";
  const dialogName = dialog?.row.name ?? "";

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Button key={f.id} type="button" size="sm" variant={filter === f.id ? "primary" : "default"} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label}
            {f.id !== "all" && <span className="num"> ({filterRows(rows, f.id).length})</span>}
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
            const candidateId = currentStage(row)?.candidateId ?? row.stages[0]?.candidateId;
            return (
              <ListRow
                key={row.applicationId}
                href={candidateId ? `/dashboard/candidates/${candidateId}` : undefined}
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
                      <Button type="button" variant={action.primary ? "primary" : "default"} aria-label={`${action.label} ${row.name}`} onClick={() => setDialog({ row, action })}>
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

      <NewLinkDialog open={dialogKind === "regenerate"} onClose={close} candidateId={dialogCandidate} name={dialogName} />
      <SendLinkDialog open={dialogKind === "send"} onClose={close} candidateId={dialogCandidate} name={dialogName} />
      <RescheduleDialog open={dialogKind === "reschedule"} onClose={close} candidateId={dialogCandidate} name={dialogName} stageN={cur?.n ?? 1} window={cur?.dateWindow} />
    </div>
  );
}
