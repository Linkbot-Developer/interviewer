"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { recorderStatus } from "@/lib/recording/recorder";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Note } from "@/components/ui/note";
import { AgencyMark } from "./agency-mark";
import { Lobby } from "./lobby";
import { MeetingConsent } from "./meeting-consent";
import { RichText } from "./rich";
import { MeetingRoom } from "./room";
import { meetingPlatforms, platformLine, stageVersionOk } from "./stage-map";
import { StageNextSteps, StageStatePage } from "./stage-pages";
import { WITHDRAW_MESSAGE, withdrawOutcome, type WithdrawOutcome } from "./withdraw-result";
import { TerminalPage, focusHeading } from "./terminal-page";
import type { CandidateConfig, JoinResult, Stage } from "./types";
import * as W from "./wording";

export { focusHeading };

/** On the closing page of a recorded interview: whether the last part of the recording has reached the server yet. */
function RecordingSaveNote() {
  const status = useSyncExternalStore(recorderStatus.subscribe, recorderStatus.get, recorderStatus.get);
  const text = W.recordingSave(status.state, status.pending);
  return text ? (
    <p className="text-caption text-ink-2" role="status">
      {text}
    </p>
  ) : null;
}

/** Withdraws consent: deletes the candidate's data from the closing screen or the room. Resolves with what the page may say (see withdraw-result.ts). */
async function withdraw(token: string): Promise<WithdrawOutcome> {
  // With the interview session cookie the server knows who this is; on a page with no session (a stage that has not started,
  // the meeting consent page) the link itself says it. The server reads the body only when there is no session.
  try {
    const response = await fetch("/api/interview/withdraw", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
    return withdrawOutcome(response.status);
  } catch {
    return withdrawOutcome(null);
  }
}

/**
 * "Stop and delete my data", then an inline confirmation that says what is deleted and what stays (approved C2).
 * On the light closing page it is the ConfirmAction pattern: focus moves to the question and it is announced.
 * `dark` is the same flow on the interview room's dark surface, where the light primitive would not fit.
 */
export function WithdrawButton({
  onDone,
  token,
  dark = false,
  stages = false,
  platformLine,
}: {
  onDone: () => void;
  token: string;
  dark?: boolean;
  /** An application with more than one stage: the confirmation is the whole-application one (approved R7). */
  stages?: boolean;
  /** The R15.3 sentence, when any stage is a meeting. */
  platformLine?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const question = stages ? W.STAGE_WITHDRAW_QUESTION : W.WITHDRAW_QUESTION;
  // With a meeting stage the approved R15.3 sentence ends the consequence (the platform keeps its own copy).
  const consequence = stages ? `${W.STAGE_WITHDRAW_CONSEQUENCE}${platformLine ? ` ${platformLine}` : ""}` : W.WITHDRAW_CONSEQUENCE;
  const run = async () => {
    setError(null);
    const outcome = await withdraw(token);
    // Only "deleted" moves on. A 401 here means the application was already erased (see withdraw-result.ts), so "deleted" is true.
    if (outcome === "deleted") onDone();
    else setError(WITHDRAW_MESSAGE[outcome]);
  };
  if (dark) return <DarkWithdraw onConfirm={run} error={error} question={question} consequence={consequence} />;
  return (
    <div>
      <ConfirmAction label="Stop and delete my data" confirmLabel="Yes, delete my data" question={question} consequence={consequence} onConfirm={run} />
      {error && (
        <div className="mt-3">
          <Note tier="problem">{error}</Note>
        </div>
      )}
    </div>
  );
}

function DarkWithdraw({ onConfirm, error, question, consequence }: { onConfirm: () => Promise<void>; error: string | null; question: string; consequence: string }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const quiet = "ui-btn ui-btn-quiet contrast-more:border-room-edge";
  return (
    <div className="max-w-full">
      {armed ? (
        <div role="group" aria-labelledby="dark-withdraw-q" className="flex flex-col items-center gap-3 text-center">
          <p id="dark-withdraw-q" tabIndex={-1} ref={focusHeading} className="text-callout max-w-prose outline-none">
            {question}
          </p>
          <p className="text-caption max-w-prose text-room-ink-2">{consequence}</p>
          <span className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              className="ui-btn ui-btn-danger"
              aria-disabled={busy || undefined}
              onClick={async () => {
                if (busy) return;
                setBusy(true);
                await onConfirm();
                setBusy(false);
              }}
            >
              {busy ? "Deleting…" : "Yes, delete my data"}
            </button>
            <button type="button" className={quiet} aria-disabled={busy || undefined} onClick={() => !busy && setArmed(false)}>
              Cancel
            </button>
          </span>
        </div>
      ) : (
        <button type="button" className={quiet} onClick={() => setArmed(true)}>
          Stop and delete my data
        </button>
      )}
      {error && (
        <p role="alert" className="text-caption mt-2 text-room-warn">
          {error}
        </p>
      )}
    </div>
  );
}

/** The meeting consent withdrawal, for an expired link where the candidate had agreed (audit F-5). Same request as the consent page. */
function WithdrawAgreement({ config, onDeleted }: { config: CandidateConfig; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The pressed button goes away when the result shows, so focus moves to the result line and it is read out (r1 s2-dS1 S2).
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (done) result.current?.focus();
  }, [done]);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/meeting/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: config.token, choice: "decline", noticeVersion: config.meeting?.noticeVersion ?? "" }),
      });
      const data = (await res.json().catch(() => ({}))) as { state?: string; error?: string };
      if (!res.ok) throw new Error(data.error ?? "failed");
      // On a multi-stage application only this stage is deleted (D-S1), so this is not the every-stage withdrawn page.
      if (config.stage) setDone(true);
      else onDeleted();
    } catch (e) {
      setError(e instanceof Error && e.message !== "failed" ? e.message : "Your choice could not be saved. Check your connection and try again.");
      setBusy(false);
    }
  };
  if (done) {
    // The stage has ended (approved R15.2); never an "I agree" again.
    return (
      <p ref={result} role="status" tabIndex={-1} className="mt-2 font-medium text-ink outline-none">
        {W.stageMeetingWithdrawn({ agency: config.agencyName, days: config.retentionDays, contact: config.privacyContact, provider: config.meeting?.providerLabel })}
      </p>
    );
  }
  return (
    <section aria-labelledby="withdraw-agreement" className="mt-2">
      <h2 id="withdraw-agreement" className="text-title3">
        Your agreement
      </h2>
      <p className="mt-2 text-ink-2">{config.stage ? W.STAGE_MEETING_WITHDRAW_EFFECT : W.MEETING_WITHDRAW_EFFECT}</p>
      <div className="mt-4">
        <Button type="button" loading={busy} onClick={run}>
          Withdraw my agreement
        </Button>
      </div>
      {error && (
        <div className="mt-3">
          <Note tier="problem">{error}</Note>
        </div>
      )}
    </section>
  );
}

export function CandidateFlow({ config, initialStage }: { config: CandidateConfig; initialStage: Stage }) {
  const [stage, setStage] = useState<Stage>(initialStage);
  const [join, setJoin] = useState<JoinResult | null>(null);
  // Typed answers are never recorded, so a candidate who joined that way gets the unrecorded closing text.
  const recorded = Boolean(config.recorded) && join?.mode !== "text";
  const ctx: W.Ctx = { agency: config.agencyName, days: config.retentionDays, contact: config.privacyContact, provider: config.meeting?.providerLabel, recorded };

  if (stage.kind === "invalid") {
    return (
      <TerminalPage config={config} title={W.LINK.invalid.title} icon="link">
        <p>{W.LINK.invalid.text}</p>
      </TerminalPage>
    );
  }
  if (stage.kind === "expired") {
    // A meeting stage's expired link still carries "Stop and delete my data" (approved R15.3, open item F-5): the platform-side promise depends on it.
    const eraseOnExpired = Boolean(config.stage && config.meeting);
    const withdrawn = config.stage?.meetingConsent === "withdrawn";
    // The stage ended by withdrawal: never offer "Withdraw my agreement" beside "You withdrew", even if the consent time is still set (r1 s2-dS1 S1).
    const agreed = config.meeting?.state === "agreed" && !withdrawn;
    return (
      <TerminalPage
        config={config}
        title={W.LINK.expired.title}
        icon="clock"
        action={
          agreed || eraseOnExpired ? (
            <div className="space-y-6">
              {agreed && <WithdrawAgreement config={config} onDeleted={() => setStage({ kind: "withdrawn" })} />}
              {withdrawn && <p role="status" className="font-medium text-ink">{W.stageMeetingWithdrawn({ ...ctx, provider: config.meeting?.providerLabel })}</p>}
              {/* The stage sentences point at this control (D-S1): "Withdraw" ends this stage, this erases every stage. */}
              {eraseOnExpired && (
                <section aria-labelledby="your-data">
                  <h2 id="your-data" className="text-title3">
                    Your data
                  </h2>
                  <div className="mt-4">
                    <WithdrawButton stages token={config.token} platformLine={platformLine(config)} onDone={() => setStage({ kind: "withdrawn" })} />
                  </div>
                </section>
              )}
            </div>
          ) : undefined
        }
      >
        <p>{W.LINK.expired.text(ctx)}</p>
      </TerminalPage>
    );
  }
  if (stage.kind === "used") {
    return (
      <TerminalPage config={config} title={W.LINK.used.title} icon="info">
        <p>{W.LINK.used.text(ctx)}</p>
      </TerminalPage>
    );
  }
  if (stage.kind === "stage_state") {
    return <StageStatePage config={config} view={stage.view} withdraw={<WithdrawButton stages token={config.token} platformLine={platformLine(config)} onDone={() => setStage({ kind: "withdrawn" })} />} />;
  }
  if (stage.kind === "withdrawn" || (stage.kind === "closed" && stage.reason === "withdrawn")) {
    // An application with more than one stage has its own withdrawn text (approved R7); every other link keeps today's.
    const paragraphs = config.stage ? W.withdrawnStages(ctx, meetingPlatforms(config)) : config.meeting ? W.withdrawnMeeting(ctx) : W.withdrawnAi(ctx);
    return (
      <TerminalPage config={config} title={W.WITHDRAWN_TITLE} icon="check" tone="ok" contact={false}>
        {paragraphs.map((text) => (
          <p key={text}>{text}</p>
        ))}
      </TerminalPage>
    );
  }
  if (stage.kind === "closed") {
    return (
      <TerminalPage config={config} title={config.firstName ? `Thank you, ${config.firstName}` : "Thank you"} icon="check" tone="ok" contact={false} hero>
        {config.stage && <p className="text-callout text-ink">{W.stageFinished(config.stage.stageN, config.stage.stageM)}</p>}
        <p className="text-callout text-ink">{W.CLOSING[stage.reason ?? "completed"] ?? W.CLOSING.completed}</p>
        {recorded && <RecordingSaveNote />}
        {/* Two short blocks, no rules. The rights text and the withdrawal are required here, so both stay visible. */}
        <section aria-labelledby="next-steps" className="pt-3">
          <h2 id="next-steps" className="text-title3 text-ink">
            What happens next
          </h2>
          {config.stage ? <StageNextSteps config={config} /> : <p className="mt-2">{W.nextSteps(ctx)}</p>}
        </section>
        <section aria-labelledby="your-data" className="pt-3">
          <h2 id="your-data" className="text-title3 text-ink">
            Your data
          </h2>
          <p className="mt-2">
            <RichText value={config.stage ? W.stageRetentionAndRights({ ...ctx, capDays: config.retentionCapDays }) : W.retentionAndRights(ctx)} mailto />
          </p>
          <div className="mt-4">
            <WithdrawButton stages={Boolean(config.stage)} token={config.token} platformLine={platformLine(config)} onDone={() => setStage({ kind: "withdrawn" })} />
          </div>
        </section>
        <p className="text-caption pt-3 text-ink-3">You can close this window now.</p>
      </TerminalPage>
    );
  }
  if ((stage.kind === "meeting" || stage.kind === "lobby") && !stageVersionOk(config)) {
    // Fail closed (approved R9): a stage link without its stage notice version never shows the consent, so nothing is stored against the single-stage text.
    return (
      <TerminalPage config={config} title={W.STAGE_NOT_READY.title} icon="clock">
        <p>{W.STAGE_NOT_READY.text}</p>
      </TerminalPage>
    );
  }
  if (stage.kind === "meeting") {
    if (!config.meeting) {
      return (
        <TerminalPage config={config} title={W.LINK.invalid.title} icon="link">
          <p>Ask the recruiter to send it again.</p>
        </TerminalPage>
      );
    }
    return (
      <MeetingConsent
        config={config}
        meeting={config.meeting}
        onDeleted={() => setStage({ kind: "withdrawn" })}
        erase={config.stage ? <WithdrawButton stages token={config.token} platformLine={platformLine(config)} onDone={() => setStage({ kind: "withdrawn" })} /> : undefined}
      />
    );
  }
  if (stage.kind === "lobby") {
    return (
      <Lobby
        config={config}
        onJoined={(result) => {
          setJoin(result);
          setStage({ kind: "room", mode: result.mode });
        }}
        onUnavailable={(kind) => setStage({ kind })}
      />
    );
  }
  if (stage.kind !== "room") return null;
  return <MeetingRoom config={config} mode={stage.mode} join={join} brand={<AgencyMark config={config} onDark />} onEnded={(reason) => setStage({ kind: "closed", reason })} />;
}
