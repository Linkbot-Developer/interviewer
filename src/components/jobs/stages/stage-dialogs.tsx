"use client";

import { useEffect, useState, type ReactNode } from "react";
import { regenerateInviteAction } from "@/app/dashboard/actions";
import { rescheduleStage, sendNextLink } from "@/app/dashboard/stages/actions";
import { Button } from "@/components/ui/button";
import { DialogSheet } from "@/components/ui/dialog-sheet";
import { Field, FieldError, Help } from "@/components/ui/field";
import { Note } from "@/components/ui/note";
import { CreatedLink, type CreatedLinkData } from "../created-link";
import { EARLY_MS, formatIn, zonedToUtc, zoneName } from "./schedule";

const LINK_NOTE = "Shown once. If you lose it, make a new one from the candidate list.";
const NO_REPLY = "No reply from the server. Reload the page and check before you try again.";

const noEmailNote = (name: string) => `For ${name}. This app does not send emails: copy the link and send it to them yourself.`;

type LinkDialogProps = { open: boolean; onClose: () => void; candidateId: string; name: string };

/** Runs one link request at a time and keeps its error or the link it made; both clear when the sheet opens. */
function useLinkRequest(open: boolean) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<CreatedLinkData | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setMade(null);
  }, [open]);

  const run = async (request: () => Promise<CreatedLinkData | string>) => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await request();
      if (typeof result === "string") setError(result);
      else setMade(result);
    } catch {
      setError(NO_REPLY);
    } finally {
      setPending(false);
    }
  };

  return { pending, error, made, run };
}

/** A sheet that shows `children` until a link is made, then the link once, to copy. */
function LinkSheet({
  open,
  onClose,
  title,
  description,
  made,
  ready,
  linkId,
  cancelLabel,
  submit,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  made: CreatedLinkData | null;
  ready: ReactNode;
  linkId: string;
  cancelLabel: string;
  submit: ReactNode;
  children: ReactNode;
}) {
  return (
    <DialogSheet
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      footer={
        made ? (
          <Button type="button" variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button type="button" variant="quiet" onClick={onClose}>
              {cancelLabel}
            </Button>
            {submit}
          </>
        )
      }
    >
      {made ? (
        <div className="flex flex-col gap-3">
          <p className="text-body" role="status">
            {ready}
          </p>
          <ul>
            <CreatedLink item={made} id={linkId} />
          </ul>
          <Help>{LINK_NOTE}</Help>
        </div>
      ) : (
        children
      )}
    </DialogSheet>
  );
}

/** "Get link": makes the link for the stage this person is on and shows it once. The old link stops working. */
export function SendLinkDialog({ open, onClose, candidateId, name }: LinkDialogProps) {
  const { pending, error, made, run } = useLinkRequest(open);
  const create = () =>
    run(async () => {
      const r = await sendNextLink(candidateId, { via: "link" });
      return r.ok && r.link ? { name, link: r.link, expiresAt: 0, calendar: r.calendar } : (r.error ?? "The link could not be created.");
    });

  return (
    <LinkSheet
      open={open}
      onClose={onClose}
      title="Get the interview link"
      description={noEmailNote(name)}
      made={made}
      ready={<>Link ready for {name}.</>}
      linkId={`send-${candidateId}`}
      cancelLabel="Not now"
      submit={
        <Button type="button" variant="primary" loading={pending} onClick={create}>
          {pending ? "Creating…" : "Create link"}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-body">Creating a link makes a new one for this stage. A link you made before stops working.</p>
        {error && <FieldError live>{error}</FieldError>}
      </div>
    </LinkSheet>
  );
}

/** "Get new link": replaces a link that was made but not opened, and shows the new one once. */
export function NewLinkDialog({ open, onClose, candidateId, name }: LinkDialogProps) {
  const { pending, error, made, run } = useLinkRequest(open);
  const create = () =>
    run(async () => {
      const r = await regenerateInviteAction(candidateId);
      return r.ok ? { name, link: r.link, expiresAt: r.expiresAt } : r.error;
    });

  return (
    <LinkSheet
      open={open}
      onClose={onClose}
      title="Get a new interview link"
      description={noEmailNote(name)}
      made={made}
      ready={<>Link ready for {name}.</>}
      linkId={`new-${candidateId}`}
      cancelLabel="Not now"
      submit={
        <Button type="button" variant="primary" loading={pending} onClick={create}>
          {pending ? "Creating…" : "Make new link"}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-body">A link is shown only once. Making a new one replaces it: the link you made before stops working.</p>
        {error && <FieldError live>{error}</FieldError>}
      </div>
    </LinkSheet>
  );
}

/** Moves a stage's time, or recovers a missed one, keeping the window's length, then makes a new link. */
export function RescheduleDialog({ open, onClose, candidateId, name, stageN, window: w }: LinkDialogProps & { stageN: number; window?: { openAt: number; closeAt: number } }) {
  const [tz, setTz] = useState("UTC");
  const [when, setWhen] = useState("");
  const [now] = useState(() => Date.now());
  const { pending, error, made, run } = useLinkRequest(open);

  useEffect(() => setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"), []);
  useEffect(() => {
    if (open) setWhen("");
  }, [open]);

  const start = when ? zonedToUtc(when, tz) : null;
  const blocker = start === null ? "Pick a date and time." : start <= now ? "Pick a time in the future." : null;
  const span = w ? w.closeAt - w.openAt : 60 * 60_000;

  const go = () => {
    if (blocker || start === null) return;
    return run(async () => {
      const openAt = start - EARLY_MS;
      const r = await rescheduleStage(candidateId, openAt, openAt + span);
      if (!r.ok) return r.error ?? "The time could not be changed.";
      const link = await sendNextLink(candidateId, { via: "link" });
      return link.ok && link.link ? { name, link: link.link, expiresAt: 0 } : (link.error ?? "The time was changed, but the new link could not be created. Use “Get new link” on the row.");
    });
  };

  return (
    <LinkSheet
      open={open}
      onClose={onClose}
      title="Reschedule"
      description={w ? `${name} did not open the Stage ${stageN} link before it closed (${formatIn(w.openAt, tz)} to ${formatIn(w.closeAt, tz)}, ${zoneName(w.openAt, tz)}).` : `Stage ${stageN} for ${name}.`}
      made={made}
      ready={
        <>
          New time set. Link ready for {name}, Stage {stageN}.
        </>
      }
      linkId={`resched-${candidateId}`}
      cancelLabel="Cancel"
      submit={
        <Button type="button" variant="primary" loading={pending} disabled={Boolean(blocker)} describedBy={blocker ? "resched-why" : undefined} onClick={go}>
          {pending ? "Rescheduling…" : "Reschedule"}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Field id="resched-when" type="datetime-local" label={`New date and time for stage ${stageN}`} value={when} onChange={(e) => setWhen(e.target.value)} help={`Entered in your zone (${tz.replace(/_/g, " ")}).`} />
        {blocker && <Help id="resched-why">{blocker}</Help>}
        <Note tier="attention">The old link stops working. A new link is made, and any calendar invitation for this stage is updated. {name} is not told by this tool.</Note>
        {error && <FieldError live>{error}</FieldError>}
      </div>
    </LinkSheet>
  );
}
