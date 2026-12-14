"use client";

import { useState } from "react";
import type { InviteResult } from "@/app/dashboard/actions";
import { inviteApplicant } from "@/app/dashboard/stages/actions";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { Segmented } from "@/components/ui/segmented";
import type { StageDef, StageMode } from "@/lib/stages/types";
import { AiInviteRows } from "../ai-invite-rows";
import type { CreatedLinkData } from "../created-link";
import { NETWORK_ERROR, type InviteRow } from "../invite-batch";
import { asMode, MODE_OPTIONS, modeLabel, stageHeading, stageKindLine } from "./stage-plan";

export const ADJUST_HINT = "Applies to the AI stages. Meeting stages are not adjusted.";

/** One key per person: the row and the email both name them, so changing the email on a row never reuses another person's key. */
export const gatedKey = (open: string, r: Pick<InviteRow, "id" | "email">) => `${open}:${r.id}:${r.email.trim().toLowerCase()}`;

/** "Format for this invitation: Unlock stages one by one · job default" with a quiet Change that opens the three cards. */
export function FormatChoice({ jobMode, mode, onChange }: { jobMode: StageMode; mode: StageMode; onChange: (m: StageMode) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-body flex flex-wrap items-center gap-x-2">
        <span>
          Format for this invitation: <strong className="font-semibold">{modeLabel(mode)}</strong>
          {mode === jobMode && <span className="text-ink-3 whitespace-nowrap"> (job default)</span>}
        </span>
        <Button type="button" size="sm" variant="quiet" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Done" : "Change"}
        </Button>
      </p>
      {open && (
        <Segmented
          name="inviteFormat"
          legend="Format for this invitation"
          variant="cards"
          value={mode}
          onChange={(v) => onChange(asMode(v))}
          options={MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label, description: o.description }))}
        />
      )}
    </div>
  );
}

/**
 * Unlock stages one by one: only the stage 1 link is created now, for one person or several. Each later stage is unlocked when you advance the
 * person, and you send that link yourself. Stage 1 is created with the same call for every person, and a repeat submit with the same key
 * returns the same application.
 */
export function GatedInvite({
  jobId,
  stages,
  idempotencyKey,
  onCreated,
}: {
  jobId: string;
  stages: StageDef[];
  idempotencyKey: string;
  onCreated: (items: CreatedLinkData[], batch: { done: number; total: number }) => void;
}) {
  const first = stages[0]!;
  const create = async (r: InviteRow): Promise<InviteResult> => {
    try {
      const res = await inviteApplicant(jobId, { name: r.name.trim(), email: r.email.trim(), mode: "gated", stages, timeFactor: r.timeFactor, allowText: r.allowText, idempotencyKey: gatedKey(idempotencyKey, r) });
      if (res.ok && res.firstLink) return { ok: true, link: res.firstLink, name: r.name.trim(), expiresAt: 0, duplicateOf: res.duplicateOf };
      return { ok: false, error: res.error ?? "The invitation could not be created." };
    } catch {
      return { ok: false, error: NETWORK_ERROR };
    }
  };
  return (
    <div className="flex flex-col gap-6">
      <p className="text-body">
        <strong className="font-semibold">{stageHeading(1, stages.length, first.title)}</strong> · {stageKindLine(first)}. The links are created now.
      </p>
      <AiInviteRows jobId={jobId} onCreated={onCreated} create={create} />
      {stages.some((s) => s.kind === "meeting") && <p className="text-caption text-ink-2">{ADJUST_HINT}</p>}
      <div>
        <p className="text-callout mb-2">Locked until you advance a person</p>
        <ul className="text-caption flex flex-col gap-1 text-ink-2">
          {stages.slice(1).map((s, i) => (
            <li key={s.id} className="inline-flex items-center gap-2">
              <Icon name="clock" size={14} />
              {stageHeading(i + 2, stages.length, s.title)}
            </li>
          ))}
        </ul>
      </div>
      <Note tier="info">Only the Stage 1 link is created now. When you advance someone, you send them the link for the next stage yourself. Nothing moves forward on its own.</Note>
    </div>
  );
}
