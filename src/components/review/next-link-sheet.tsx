"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { sendNextLink } from "@/app/dashboard/stages/actions";
import { Button } from "@/components/ui/button";
import { DialogSheet } from "@/components/ui/dialog-sheet";
import { FieldError } from "@/components/ui/field";
import { windowText } from "./stage-parts";

export type NextStage = {
  /** Empty until the stage has a session (a gated application makes it when the recruiter advances). */
  candidateId: string;
  n: number;
  total: number;
  title: string;
  /** Unknown while the stage has no session yet. */
  kind?: "ai" | "meeting";
  /** The planned window, when the job is scheduled. Shown read-only. */
  window?: { openAt: number; closeAt: number };
};

/**
 * "Get the next interview link": opened by the recruiter's own Advance click, or from the "Get the Stage N link" button
 * when they chose "Not now". Nothing is sent until they press Create link or Send invitation. The link is shown
 * once with a Copy button.
 */
export function NextLinkSheet({ open, onClose, name, next, canInvite }: { open: boolean; onClose: () => void; name: string; next: NextStage; canInvite: boolean }) {
  const candidateId = next.candidateId;
  const [result, setResult] = useState<{ link?: string; calendar?: { ok: boolean; message: string } } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const [pending, startTransition] = useTransition();

  const sending = useRef(false);
  const send = (via: "link" | "calendar") => {
    if (sending.current || result) return; // one request per open: a second press while one is in flight is ignored
    sending.current = true;
    startTransition(async () => {
      setError(null);
      try {
        const r = await sendNextLink(candidateId, { via });
        if (!r.ok) setError(r.error ?? "The link could not be made. Check your connection and try again.");
        else setResult({ link: r.link, calendar: r.calendar });
      } catch {
        setError("The link could not be made. Check your connection and try again.");
      } finally {
        sending.current = false;
      }
    });
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(result!.link!);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };

  const close = () => {
    setResult(null);
    setError(null);
    setCopy("idle");
    onClose();
  };

  return (
    <DialogSheet
      open={open}
      onClose={close}
      title={result ? `Link ready for ${name}, Stage ${next.n}` : "Get the next interview link"}
      description={result ? undefined : `Stage ${next.n} of ${next.total} for ${name}`}
      footer={
        result ? (
          <Button type="button" variant="primary" onClick={close}>Done</Button>
        ) : (
          <>
            <Button type="button" variant="quiet" onClick={close}>Not now</Button>
            {canInvite && (
              <Button type="button" variant="primary" loading={pending} disabled={pending} onClick={() => send("calendar")}>{pending ? "Sending…" : "Send invitation"}</Button>
            )}
            <Button type="button" variant={canInvite ? "default" : "primary"} loading={pending} disabled={pending} onClick={() => send("link")}>{pending ? "Creating…" : "Create link"}</Button>
          </>
        )
      }
    >
      {result ? (
        <div className="space-y-3" role="status">
          {result.link && (
            <>
              <label className="ui-label" htmlFor="next-link">Interview link</label>
              <div className="flex flex-wrap gap-2">
                <input id="next-link" readOnly value={result.link} className="ui-field min-w-0 flex-1 font-mono" onFocus={(e) => e.currentTarget.select()} />
                <Button type="button" onClick={copyLink}>{copy === "copied" ? "Copied" : "Copy link"}</Button>
              </div>
              {copy === "failed" && <FieldError live>Could not copy. Select the link and copy it yourself.</FieldError>}
              <p className="text-caption text-ink-3">Shown once. If you lose it, make a new one from the candidate list.</p>
            </>
          )}
          {result.calendar && <p className="text-body">{result.calendar.message}</p>}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-body">
            You advanced <strong>{name}</strong> to <strong>Stage {next.n} of {next.total}: {next.title}</strong>{next.kind ? ` (${next.kind === "meeting" ? "meeting" : "AI interview"})` : ""}. That was your decision. This app does not send emails: copy the link and send it to them yourself.
          </p>
          {next.window && (
            <p className="text-body text-ink-2">
              Planned for <WindowInOwnZone window={next.window} />. Reschedule it from the pipeline if that needs to change.
            </p>
          )}
          {error && <FieldError live>{error}</FieldError>}
        </div>
      )}
    </DialogSheet>
  );
}

/** The window in UTC on the first render (same on server and client), then in the reader's own zone once the browser has loaded. */
function WindowInOwnZone({ window: w }: { window: { openAt: number; closeAt: number } }) {
  const [text, setText] = useState(() => windowText(w));
  useEffect(() => setText(windowText(w, Intl.DateTimeFormat().resolvedOptions().timeZone)), [w.openAt, w.closeAt]);
  return <span className="num">{text}</span>;
}

/** The quiet "Get the Stage N link" button for a stage that was advanced but whose link is not made yet. */
export function SendLinkButton({ name, next, canInvite }: { name: string; next: NextStage; canInvite: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="quiet" onClick={() => setOpen(true)}>Get the Stage {next.n} link</Button>
      <NextLinkSheet open={open} onClose={() => setOpen(false)} name={name} next={next} canInvite={canInvite} />
    </>
  );
}
