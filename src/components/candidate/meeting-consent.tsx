"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { postJson } from "@/lib/post-json";
import { AddToCalendar } from "./add-to-calendar";
import { RichText } from "./rich";
import { CandidateShell } from "./shell";
import { StageBlock } from "./stage-view";
import type { CandidateConfig, MeetingInfo } from "./types";
import * as W from "./wording";

const SAVE_FAILED = "Your choice could not be saved. Check your connection and try again.";

type ConsentError = { message: string; stale: boolean };

/** Posts the candidate's meeting transcript choice. `stale` marks a 409: the notice changed and the page must reload. */
export async function sendMeetingChoice(body: { token: string; choice: "agree" | "decline"; noticeVersion: string }): Promise<{ ok: true; state?: string } | { ok: false; error: ConsentError }> {
  try {
    const res = await postJson("/api/meeting/consent", body);
    const data = (await res.json().catch(() => ({}))) as { state?: string; error?: string };
    if (res.ok) return { ok: true, state: data.state };
    const message = data.error ?? "failed";
    return { ok: false, error: { message: message !== "failed" ? message : SAVE_FAILED, stale: res.status === 409 } };
  } catch (e) {
    return { ok: false, error: { message: e instanceof Error && e.message !== "failed" ? e.message : SAVE_FAILED, stale: false } };
  }
}

/** Consent page for an interview a person runs on a meeting platform: the candidate agrees or declines to the transcript import. */
export function MeetingConsent({ config, meeting, onDeleted, erase }: { config: CandidateConfig; meeting: MeetingInfo; onDeleted: () => void; erase?: React.ReactNode }) {
  const [withdrawn, setWithdrawn] = useState(config.stage?.meetingConsent === "withdrawn");
  const [state, setState] = useState(withdrawn ? "declined" : meeting.state);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ConsentError | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const chose = useRef(false);
  useEffect(() => {
    document.title = "Your interview";
    heading.current?.focus();
  }, []);
  useEffect(() => {
    if (chose.current) status.current?.focus();
  }, [state]);

  const choose = async (choice: "agree" | "decline") => {
    setBusy(true);
    setError(null);
    chose.current = true;
    const wasAgreed = state === "agreed";
    const data = await sendMeetingChoice({ token: config.token, choice, noticeVersion: meeting.noticeVersion });
    setBusy(false);
    if (!data.ok) return setError(data.error);
    if (data.state === "deleted" && !config.stage) return onDeleted();
    if (config.stage && choice === "decline" && (wasAgreed || data.state === "deleted")) setWithdrawn(true);
    setState(data.state === "agreed" ? "agreed" : "declined");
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

      {config.calendar && <AddToCalendar calendar={config.calendar} showTime={false} />}

      {config.stage && <StageBlock stage={config.stage} />}

      <h2 className="text-title3 mt-8">{W.MEETING_HEADING}</h2>
      <ul className="mt-3 list-disc space-y-3 pl-6 text-ink-2">
        {points.map((point, i) => (
          <li key={i}>
            <RichText value={point} />
          </li>
        ))}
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
