"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { RichText } from "./rich";
import { CandidateShell } from "./shell";
import { StageBlock } from "./stage-view";
import type { CandidateConfig, MeetingInfo } from "./types";
import * as W from "./wording";

/**
 * Consent page for an interview a person runs on a meeting platform. Nothing is
 * imported unless the candidate agrees here; they can change their mind until the link expires.
 * The text is approved-wording section G (wording.ts), the same services list as the lobby (the page builds it).
 */
export function MeetingConsent({ config, meeting, onDeleted, erase }: { config: CandidateConfig; meeting: MeetingInfo; onDeleted: () => void; /** A meeting stage: the whole-application "Stop and delete my data" control (approved R7, owner decision D-S1). */ erase?: React.ReactNode }) {
  // 'withdrawn' (t77's meetingConsent) = agreed, then withdrew: on a multi-stage application that ended the stage, so the page never offers "I agree" again (approved R15.2).
  const [withdrawn, setWithdrawn] = useState(config.stage?.meetingConsent === "withdrawn");
  const [state, setState] = useState(withdrawn ? "declined" : meeting.state);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const chose = useRef(false);
  useEffect(() => {
    document.title = "Your interview";
    heading.current?.focus();
  }, []);
  // The button that was pressed changes or goes away, so focus lands on the status line that says what happened.
  useEffect(() => {
    if (chose.current) status.current?.focus();
  }, [state]);

  const choose = async (choice: "agree" | "decline") => {
    setBusy(true);
    setError(null);
    chose.current = true;
    const wasAgreed = state === "agreed";
    try {
      const res = await fetch("/api/meeting/consent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: config.token, choice, noticeVersion: meeting.noticeVersion }) });
      const data = (await res.json().catch(() => ({}))) as { state?: string; error?: string };
      if (!res.ok) {
        const message = data.error ?? "failed";
        throw Object.assign(new Error(message), { stale: res.status === 409 });
      }
      // On a multi-stage application the server ends this stage only (D-S1): the page stays and says so (R15.2), and the
      // every-stage withdrawn page is reserved for "Stop and delete my data". Declining before ever agreeing is not a withdrawal.
      if (data.state === "deleted" && !config.stage) return onDeleted();
      if (config.stage && choice === "decline" && (wasAgreed || data.state === "deleted")) setWithdrawn(true);
      setState(data.state === "agreed" ? "agreed" : "declined");
    } catch (e) {
      const message = e instanceof Error && e.message !== "failed" ? e.message : "Your choice could not be saved. Check your connection and try again.";
      setError({ message, stale: Boolean((e as { stale?: boolean }).stale) });
    } finally {
      setBusy(false);
    }
  };

  const ctx: W.Ctx = { agency: config.agencyName, days: config.retentionDays, contact: config.privacyContact, provider: meeting.providerLabel };
  const stages = Boolean(config.stage);
  const points = W.meetingPoints(ctx, meeting.needsRecording, config.processors.map((p) => p.name), stages);
  const stageEnded = stages && withdrawn;
  const statusText = stageEnded ? W.stageMeetingWithdrawn(ctx) : W.meetingStatus(ctx, stages)[state];
  const when = meeting.meetingAt ? new Date(meeting.meetingAt).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" }) : null;
  return (
    <CandidateShell config={config}>
      <h1 tabIndex={-1} ref={heading} className="text-title2 outline-none">
        Your interview for {config.jobTitle}
      </h1>
      <p className="mt-3 text-ink-2">
        {config.firstName ? `Hello ${config.firstName}. ` : ""}A member of the {config.agencyName} team will interview you on <strong className="font-semibold text-ink">{meeting.providerLabel}</strong>
        {when ? (
          <>
            {" "}on <strong className="font-semibold text-ink">{when}</strong>
          </>
        ) : null}
        .
      </p>
      {meeting.meetingUrl && (
        <p className="mt-4">
          <span className="text-caption text-ink-3">Meeting link</span>
          <br />
          <a className="font-medium break-all text-accent-ink underline" href={meeting.meetingUrl} rel="noopener noreferrer" target="_blank">
            {meeting.meetingUrl}
          </a>
        </p>
      )}

      {/* A meeting stage: the stage block goes above the bullets, open (approved R8). The page only renders while the stage is open (R6). */}
      {config.stage && <StageBlock stage={config.stage} />}

      {/* The points are the notice for this page, so they are a plain visible list: nothing collapses here (approved-wording Q1.7). */}
      <h2 className="text-title3 mt-8">{W.MEETING_HEADING}</h2>
      <ul className="mt-3 list-disc space-y-3 pl-6 text-ink-2">
        {points.map((point, i) => (
          <li key={i}>
            <RichText value={point} />
          </li>
        ))}
        {/* A meeting stage adds one bullet about withdrawing (approved R15.4). */}
        {stages && <li>{W.STAGE_MEETING_CHOICE}</li>}
      </ul>
      <p className="mt-4 text-ink-2">
        <RichText value={W.meetingDecline(ctx)} />
      </p>

      <div ref={status} role="status" tabIndex={-1} className="mt-8 flex items-start gap-3 font-medium text-ink outline-none">
        <span className="mt-1 shrink-0 text-ink-2">
          <Icon name={state === "agreed" ? "check" : "info"} size={20} />
        </span>
        <span>{statusText}</span>
      </div>

      {/* After a withdrawal the stage has ended: neither button is offered (approved R15.2). */}
      {!stageEnded && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {state !== "agreed" && (
            <Button type="button" loading={busy} onClick={() => choose("agree")}>
              I agree
            </Button>
          )}
          {state !== "declined" && (
            <Button type="button" loading={busy} onClick={() => choose("decline")}>
              {state === "agreed" ? "Withdraw my agreement" : "I decline"}
            </Button>
          )}
        </div>
      )}

      {error && (
        <div className="mt-4 space-y-3">
          <Note tier="problem">{error.message}</Note>
          {error.stale && (
            <Button type="button" variant="primary" onClick={() => window.location.reload()}>
              Reload this page
            </Button>
          )}
        </div>
      )}

      {config.stage && erase && (
        <section aria-labelledby="your-data" className="mt-8">
          <h2 id="your-data" className="text-title3">
            Your data
          </h2>
          <div className="mt-4">{erase}</div>
        </section>
      )}
    </CandidateShell>
  );
}
