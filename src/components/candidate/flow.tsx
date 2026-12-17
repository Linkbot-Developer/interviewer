"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { recorderStatus } from "@/lib/recording/recorder";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Note } from "@/components/ui/note";
import { AgencyMark } from "./agency-mark";
import { DarkWithdraw } from "./dark-withdraw";
import { Lobby } from "./lobby";
import { MeetingConsent, sendMeetingChoice } from "./meeting-consent";
import { RichText } from "./rich";
import { MeetingRoom } from "./room";
import { meetingPlatforms, platformLine, stageVersionOk } from "./stage-map";
import { StageNextSteps, StageStatePage } from "./stage-pages";
import { WITHDRAW_MESSAGE, withdrawOutcome, type WithdrawOutcome } from "./withdraw-result";
import { TerminalPage } from "./terminal-page";
import type { CandidateConfig, JoinResult, Stage } from "./types";
import * as W from "./wording";

function RecordingSaveNote() {
  const status = useSyncExternalStore(recorderStatus.subscribe, recorderStatus.get, recorderStatus.get);
  const text = W.recordingSave(status.state, status.pending);
  return text ? (
    <p className="text-caption text-ink-2" role="status">
      {text}
    </p>
  ) : null;
}

/** Deletes the candidate's data. The server identifies the candidate by session cookie, or by `token` when there is no session. */
async function withdraw(token: string): Promise<WithdrawOutcome> {
  try {
    const response = await fetch("/api/interview/withdraw", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
    return withdrawOutcome(response.status);
  } catch {
    return withdrawOutcome(null);
  }
}

/** "Stop and delete my data" with an inline confirmation. `stages` uses the whole-application wording; `dark` is the room's variant. */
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
  stages?: boolean;
  platformLine?: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const question = stages ? W.STAGE_WITHDRAW_QUESTION : W.WITHDRAW_QUESTION;
  const consequence = stages ? `${W.STAGE_WITHDRAW_CONSEQUENCE}${platformLine ? ` ${platformLine}` : ""}` : W.WITHDRAW_CONSEQUENCE;
  const run = async () => {
    setError(null);
    const outcome = await withdraw(token);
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

/** Withdraws an agreed meeting consent from an expired link. On a stage link it ends only this stage and says so in place. */
function WithdrawAgreement({ config, onDeleted }: { config: CandidateConfig; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (done) result.current?.focus();
  }, [done]);
  const run = async () => {
    setBusy(true);
    setError(null);
    const data = await sendMeetingChoice({ token: config.token, choice: "decline", noticeVersion: config.meeting?.noticeVersion ?? "" });
    if (!data.ok) {
      setError(data.error.message);
      setBusy(false);
      return;
    }
    if (config.stage) setDone(true);
    else onDeleted();
  };
  if (done) {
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
  const ctx: W.Ctx = { agency: config.agencyName, days: config.retentionDays, contact: config.privacyContact, provider: config.meeting?.providerLabel, recorded: config.recorded };
  const toWithdrawn = () => setStage({ kind: "withdrawn" });

  if (stage.kind === "invalid") {
    return (
      <TerminalPage config={config} title={W.LINK.invalid.title} icon="link">
        <p>{W.LINK.invalid.text}</p>
      </TerminalPage>
    );
  }
  if (stage.kind === "expired") {
    const eraseOnExpired = Boolean(config.stage && config.meeting);
    const withdrawn = config.stage?.meetingConsent === "withdrawn";
    const agreed = config.meeting?.state === "agreed" && !withdrawn;
    return (
      <TerminalPage
        config={config}
        title={W.LINK.expired.title}
        icon="clock"
        action={
          agreed || eraseOnExpired ? (
            <div className="space-y-6">
              {agreed && <WithdrawAgreement config={config} onDeleted={toWithdrawn} />}
              {withdrawn && <p role="status" className="font-medium text-ink">{W.stageMeetingWithdrawn(ctx)}</p>}
              {eraseOnExpired && (
                <section aria-labelledby="your-data">
                  <h2 id="your-data" className="text-title3">
                    Your data
                  </h2>
                  <div className="mt-4">
                    <WithdrawButton stages token={config.token} platformLine={platformLine(config)} onDone={toWithdrawn} />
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
    return <StageStatePage config={config} view={stage.view} withdraw={<WithdrawButton stages token={config.token} platformLine={platformLine(config)} onDone={toWithdrawn} />} />;
  }
  if (stage.kind === "withdrawn" || (stage.kind === "closed" && stage.reason === "withdrawn")) {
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
        {config.recorded && <RecordingSaveNote />}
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
            <WithdrawButton stages={Boolean(config.stage)} token={config.token} platformLine={platformLine(config)} onDone={toWithdrawn} />
          </div>
        </section>
        <p className="text-caption pt-3 text-ink-3">You can close this window now.</p>
      </TerminalPage>
    );
  }
  if ((stage.kind === "meeting" || stage.kind === "lobby") && !stageVersionOk(config)) {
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
        onDeleted={toWithdrawn}
        erase={config.stage ? <WithdrawButton stages token={config.token} platformLine={platformLine(config)} onDone={toWithdrawn} /> : undefined}
      />
    );
  }
  if (stage.kind === "lobby") {
    return (
      <Lobby
        config={config}
        onJoined={(result) => {
          setJoin(result);
          setStage({ kind: "room" });
        }}
        onUnavailable={(kind) => setStage({ kind })}
      />
    );
  }
  return <MeetingRoom config={config} join={join} brand={<AgencyMark config={config} onDark />} onEnded={(reason) => setStage({ kind: "closed", reason })} />;
}
