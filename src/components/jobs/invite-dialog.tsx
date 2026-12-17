"use client";

import { useCallback, useRef, useState, type ComponentProps } from "react";
import { InvitePanel } from "@/components/invite-panel";
import { Button } from "@/components/ui/button";
import { DialogSheet } from "@/components/ui/dialog-sheet";

type PanelProps = Pick<ComponentProps<typeof InvitePanel>, "jobId" | "calendarLabel" | "calendarPerson" | "meetingProviders" | "stageJob">;

/** The job page's Invite button: a modal sheet holding the invite panel, which stays mounted while the sheet is closed. */
export function InviteDialog({ description, ...panel }: PanelProps & { description: string }) {
  const [open, setOpen] = useState(false);
  const [idempotencyKey, setKey] = useState(() => crypto.randomUUID());
  const [uncopied, setUncopied] = useState(0);
  const [warn, setWarn] = useState(false);
  const acknowledged = useRef(0);
  const pressedOnBackdrop = useRef(false);
  const openDialog = () => {
    setKey(crypto.randomUUID());
    setWarn(false);
    setOpen(true);
  };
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
        <InvitePanel {...panel} idempotencyKey={idempotencyKey} onUncopiedChange={onUncopiedChange} closeWarning={warn} onDone={requestClose} />
      </DialogSheet>
    </div>
  );
}
