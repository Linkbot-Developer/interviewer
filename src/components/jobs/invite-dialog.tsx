"use client";

import { useCallback, useRef, useState } from "react";
import { InvitePanel } from "@/components/invite-panel";
import { Button } from "@/components/ui/button";
import { DialogSheet } from "@/components/ui/dialog-sheet";
import type { StageDef, StageMode } from "@/lib/stages/types";

/**
 * The job page's one primary action. "Invite" opens a modal sheet holding the invite panel. The panel stays
 * mounted while the sheet is closed, so the links created in this visit are still listed when it is opened
 * again: a link is stored only as a hash and cannot be shown a second time.
 */
export function InviteDialog({
  jobId,
  description,
  calendarLabel = null,
  calendarPerson = null,
  meetingProviders = [],
  stageJob,
}: {
  /** Present only for a job with stages. */
  stageJob?: { mode: StageMode; stages: StageDef[]; agencyTz?: string };
  jobId: string;
  description: string;
  calendarLabel?: string | null;
  calendarPerson?: { name: string | null; connectHref: string } | null;
  meetingProviders?: { id: string; label: string; refHint: string }[];
}) {
  const [open, setOpen] = useState(false);
  // One idempotency key per dialog open: a staged invitation submitted twice in one open (a double click, a retry after a
  // lost reply) is the same application. Opening the dialog again starts a new one.
  const [idempotencyKey, setKey] = useState(() => crypto.randomUUID());
  const openDialog = () => {
    setKey(crypto.randomUUID());
    setWarn(false);
    setOpen(true);
  };
  // A link is stored only as a hash and shown once, so closing with one not copied asks once first.
  const [uncopied, setUncopied] = useState(0);
  const [warn, setWarn] = useState(false);
  const acknowledged = useRef(0);
  const requestClose = () => {
    if (uncopied > acknowledged.current && !warn) {
      setWarn(true);
      return;
    }
    acknowledged.current = uncopied;
    setWarn(false);
    setOpen(false);
  };
  const onUncopiedChange = useCallback((n: number) => {
    setUncopied(n);
    if (n === 0) setWarn(false);
  }, []);
  // A drag that starts inside the sheet (selecting a link's text) and ends on the backdrop produces a click on the
  // dialog element. DialogSheet closes on that click, so stop it here unless the press also began on the backdrop.
  const pressedOnBackdrop = useRef(false);
  const isBackdrop = (t: EventTarget) => t instanceof HTMLElement && t.tagName === "DIALOG";
  return (
    <div
      className="contents"
      onPointerDownCapture={(e) => {
        pressedOnBackdrop.current = isBackdrop(e.target);
      }}
      onClickCapture={(e) => {
        if (isBackdrop(e.target) && !pressedOnBackdrop.current) e.stopPropagation();
      }}
    >
      <Button variant="primary" icon="link" onClick={openDialog}>
        Invite
      </Button>
      <DialogSheet open={open} onClose={requestClose} title="Invite candidates" description={description}>
        <InvitePanel jobId={jobId} calendarLabel={calendarLabel} calendarPerson={calendarPerson} meetingProviders={meetingProviders} stageJob={stageJob} idempotencyKey={idempotencyKey} onUncopiedChange={onUncopiedChange} closeWarning={warn} onDone={requestClose} />
      </DialogSheet>
    </div>
  );
}
