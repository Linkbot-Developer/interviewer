"use client";

import { useEffect, useState } from "react";
import { regenerateInviteAction } from "@/app/dashboard/actions";
import { rescheduleStage, sendNextLink } from "@/app/dashboard/stages/actions";
import { Button } from "@/components/ui/button";
import { DialogSheet } from "@/components/ui/dialog-sheet";
import { Field, FieldError, Help } from "@/components/ui/field";
import { Note } from "@/components/ui/note";
import { CreatedLink, type CreatedLinkData } from "../created-link";
import { EARLY_MIN, formatIn, zonedToUtc, zoneName } from "./schedule";

// Two sheets on a pipeline row. Neither records a decision: they hand out a link, or move a time. Every call is the recruiter's own click.

const LINK_NOTE = "Shown once. If you lose it, make a new one from the candidate list.";

/** "Get link": makes the link for the stage this person is on and shows it once, to copy. A link already shown is replaced; the old one stops working. */
export function SendLinkDialog({ open, onClose, candidateId, name }: { open: boolean; onClose: () => void; candidateId: string; name: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<CreatedLinkData | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setMade(null);
  }, [open]);

  const create = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const r = await sendNextLink(candidateId, { via: "link" });
      if (r.ok && r.link) setMade({ name, link: r.link, expiresAt: 0, calendar: r.calendar });
      else setError(r.error ?? "The link could not be created.");
    } catch {
      setError("No reply from the server. Reload the page and check before you try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <DialogSheet
      open={open}
      onClose={onClose}
      title="Get the interview link"
      description={`For ${name}. This app does not send emails: copy the link and send it to them yourself.`}
      footer={
        made ? (
          <Button type="button" variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button type="button" variant="quiet" onClick={onClose}>
              Not now
            </Button>
            <Button type="button" variant="primary" loading={pending} onClick={create}>
              {pending ? "Creating…" : "Create link"}
            </Button>
          </>
        )
      }
    >
      {made ? (
        <div className="flex flex-col gap-3">
          <p className="text-body" role="status">
            Link ready for {name}.
          </p>
          <ul>
            <CreatedLink item={made} id={`send-${candidateId}`} />
          </ul>
          <Help>{LINK_NOTE}</Help>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-body">Creating a link makes a new one for this stage. A link you made before stops working.</p>
          {error && <FieldError live>{error}</FieldError>}
        </div>
      )}
    </DialogSheet>
  );
}

/**
 * "Get new link" for a stage whose link was made but not opened. The first link is shown only once, so a lost one is replaced:
 * the new link is shown once, to copy, and the old one stops working. Nothing is emailed.
 */
export function NewLinkDialog({ open, onClose, candidateId, name }: { open: boolean; onClose: () => void; candidateId: string; name: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<CreatedLinkData | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setMade(null);
  }, [open]);

  const create = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const r = await regenerateInviteAction(candidateId);
      if (r.ok) setMade({ name, link: r.link, expiresAt: r.expiresAt });
      else setError(r.error);
    } catch {
      setError("No reply from the server. Reload the page and check before you try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <DialogSheet
      open={open}
      onClose={onClose}
      title="Get a new interview link"
      description={`For ${name}. This app does not send emails: copy the link and send it to them yourself.`}
      footer={
        made ? (
          <Button type="button" variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button type="button" variant="quiet" onClick={onClose}>
              Not now
            </Button>
            <Button type="button" variant="primary" loading={pending} onClick={create}>
              {pending ? "Creating…" : "Make new link"}
            </Button>
          </>
        )
      }
    >
      {made ? (
        <div className="flex flex-col gap-3">
          <p className="text-body" role="status">
            Link ready for {name}.
          </p>
          <ul>
            <CreatedLink item={made} id={`new-${candidateId}`} />
          </ul>
          <Help>{LINK_NOTE}</Help>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-body">A link is shown only once. Making a new one replaces it: the link you made before stops working.</p>
          {error && <FieldError live>{error}</FieldError>}
        </div>
      )}
    </DialogSheet>
  );
}

/** Moves a stage's time, or recovers a missed one. The window keeps its length; a new link is made after. */
export function RescheduleDialog({
  open,
  onClose,
  candidateId,
  name,
  stageN,
  window: w,
}: {
  open: boolean;
  onClose: () => void;
  candidateId: string;
  name: string;
  stageN: number;
  /** The stage's current window (UTC ms), when it has one. */
  window?: { openAt: number; closeAt: number };
}) {
  const [tz, setTz] = useState("UTC");
  const [when, setWhen] = useState("");
  const [now] = useState(() => Date.now());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<CreatedLinkData | null>(null);

  useEffect(() => setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"), []);
  useEffect(() => {
    if (!open) return;
    setWhen("");
    setError(null);
    setMade(null);
  }, [open]);

  const start = when ? zonedToUtc(when, tz) : null;
  const blocker = start === null ? "Pick a date and time." : start <= now ? "Pick a time in the future." : null;
  const span = w ? w.closeAt - w.openAt : 60 * 60_000;

  const go = async () => {
    if (pending || blocker || start === null) return;
    setPending(true);
    setError(null);
    try {
      const openAt = start - EARLY_MIN * 60_000;
      const r = await rescheduleStage(candidateId, openAt, openAt + span);
      if (!r.ok) {
        setError(r.error ?? "The time could not be changed.");
        return;
      }
      const link = await sendNextLink(candidateId, { via: "link" });
      if (link.ok && link.link) setMade({ name, link: link.link, expiresAt: 0 });
      else setError(link.error ?? "The time was changed, but the new link could not be created. Use “Get new link” on the row.");
    } catch {
      setError("No reply from the server. Reload the page and check before you try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <DialogSheet
      open={open}
      onClose={onClose}
      title="Reschedule"
      description={w ? `${name} did not open the Stage ${stageN} link before it closed (${formatIn(w.openAt, tz)} to ${formatIn(w.closeAt, tz)}, ${zoneName(w.openAt, tz)}).` : `Stage ${stageN} for ${name}.`}
      footer={
        made ? (
          <Button type="button" variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button type="button" variant="quiet" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" variant="primary" loading={pending} disabled={Boolean(blocker)} describedBy={blocker ? "resched-why" : undefined} onClick={go}>
              {pending ? "Rescheduling…" : "Reschedule"}
            </Button>
          </>
        )
      }
    >
      {made ? (
        <div className="flex flex-col gap-3">
          <p className="text-body" role="status">
            New time set. Link ready for {name}, Stage {stageN}.
          </p>
          <ul>
            <CreatedLink item={made} id={`resched-${candidateId}`} />
          </ul>
          <Help>{LINK_NOTE}</Help>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Field id="resched-when" type="datetime-local" label={`New date and time for stage ${stageN}`} value={when} onChange={(e) => setWhen(e.target.value)} help={`Entered in your zone (${tz.replace(/_/g, " ")}).`} />
          {blocker && <Help id="resched-why">{blocker}</Help>}
          <Note tier="attention">The old link stops working. A new link is made, and any calendar invitation for this stage is updated. {name} is not told by this tool.</Note>
          {error && <FieldError live>{error}</FieldError>}
        </div>
      )}
    </DialogSheet>
  );
}
