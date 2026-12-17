"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Help } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { CannotSpeak, DeviceList } from "./device-check";
import { InterviewTime } from "./interview-time";
import { DEFAULT_PARTS_OPEN, NoticeParts } from "./notice-parts";
import { ReloadNote } from "./reload-note";
import { BackLink, CandidateShell } from "./shell";
import { StageBlock, StageDateBlock } from "./stage-view";
import type { CandidateConfig, JoinResult } from "./types";
import { useLobbyDevices } from "./use-lobby-devices";
import * as W from "./wording";

type Unavailable = "expired" | "used" | "invalid";

const unavailableKind = (error = ""): Unavailable => (/expired/i.test(error) ? "expired" : /used/i.test(error) ? "used" : "invalid");

export function Lobby({ config, onJoined, onUnavailable }: { config: CandidateConfig; onJoined: (result: JoinResult) => void; onUnavailable: (kind: Unavailable) => void }) {
  const [step, setStepState] = useState<"notice" | "devices">("notice");
  const moved = useRef(false);
  const setStep = (next: "notice" | "devices") => {
    moved.current = true;
    setStepState(next);
  };
  const stepHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = step === "notice" ? "Before you start" : "Device check";
    if (moved.current) stepHeading.current?.focus();
  }, [step]);
  const [consent, setConsent] = useState(false);
  const [partsOpen, setPartsOpen] = useState<boolean[]>(DEFAULT_PARTS_OPEN);
  const devices = useLobbyDevices(config.caps.serverStt);
  const { camera, mic, sttSupported } = devices;
  const deviceMsg = useRef<HTMLDivElement>(null);
  const joinButton = useRef<HTMLButtonElement>(null);
  const [enabledByUser, setEnabledByUser] = useState(0);
  useEffect(() => {
    if (enabledByUser === 0) return;
    const join = joinButton.current;
    if (join && join.getAttribute("aria-disabled") !== "true") join.focus();
    else deviceMsg.current?.focus();
  }, [enabledByUser, mic, sttSupported]);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);

  async function join() {
    const stream = devices.currentStream();
    if (!stream) return;
    setJoining(true);
    setError(null);
    const ctx = devices.audioContext();
    void ctx.resume();
    try {
      const res = await fetch("/api/interview/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: config.token, consent: true, mode: "voice", noticeVersion: config.noticeVersion }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 410) return onUnavailable(unavailableKind(data.error));
        if (res.status === 409) setStale(true);
        setError(data.error ?? "The interview could not be started. Please try again.");
        return;
      }
      devices.handOver();
      onJoined({ stream, audioContext: ctx });
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
    } finally {
      setJoining(false);
    }
  }

  const voiceReady = mic === "ok" && sttSupported;
  const ctx = W.wordingCtx(config, { recorded: config.recorded });
  const joinWhy = mic !== "unknown" && !voiceReady && !joining ? "You can join when your microphone works." : null;
  const hello = config.firstName ? `Hello ${config.firstName}. ` : "";

  if (step === "notice") {
    return (
      <CandidateShell config={config} step={1}>
        {config.stage ? (
          <>
            <p className="text-caption text-ink-2">
              Stage {config.stage.stageN} of {config.stage.stageM}
            </p>
            <h1 className="text-title1 mt-1">{config.stage.title}</h1>
            <p className="mt-3 text-ink-2">
              {hello}
              {config.jobTitle} at {config.agencyName}
            </p>
            <StageDateBlock config={config} />
          </>
        ) : (
          <>
            <h1 className="text-title1">{config.jobTitle}</h1>
            <p className="mt-3 text-ink-2">
              {hello}This is a {config.lengthMinutes}-minute interview in {config.languageLabel}. It has {config.roundCount} short parts. You can do it now, all at once.
            </p>
          </>
        )}
        <InterviewTime config={config} />

        <section aria-labelledby="ai-heading" className="mt-8">
          <h2 id="ai-heading" ref={stepHeading} tabIndex={-1} className="text-title3 outline-none">
            {W.AI_HEADING}
          </h2>
          <p className="mt-2 text-ink-2">{W.AI_INTRO}</p>
        </section>

        {config.stage && <StageBlock stage={config.stage} />}

        <NoticeParts config={config} open={partsOpen} onOpenChange={setPartsOpen} />

        <label className="mt-8 flex cursor-pointer items-start gap-3 rounded-control border border-edge bg-sheet p-4">
          <input type="checkbox" className="mt-1 size-6 shrink-0 accent-[var(--accent-fill)]" checked={consent} onChange={(e) => setConsent(e.target.checked)} aria-describedby={consent ? undefined : "consent-why"} />
          <span>{config.stage ? W.stageConsentLabel(ctx) : W.consentLabel(ctx)}</span>
        </label>
        <div className="mt-6">
          <Button type="button" variant="primary" className="w-full sm:w-auto" disabled={!consent} describedBy={consent ? undefined : "consent-why"} onClick={() => setStep("devices")}>
            Continue to device check
          </Button>
          {!consent && <Help id="consent-why">Tick the box above to continue.</Help>}
        </div>
      </CandidateShell>
    );
  }

  return (
    <CandidateShell config={config} step={2}>
      <BackLink label="the notice" onClick={() => setStep("notice")} disabled={joining} />
      <h1 ref={stepHeading} tabIndex={-1} className="text-title2 outline-none">
        Check your camera and microphone
      </h1>
      <p className="mt-2 text-ink-2">The interview is spoken, so a working microphone is needed.</p>

      <div className="relative mt-6 aspect-video overflow-hidden rounded-card bg-room">
        <video ref={devices.videoRef} autoPlay playsInline muted className={`size-full -scale-x-100 object-cover ${camera === "ok" ? "" : "hidden"}`} />
        {camera !== "ok" && (
          <div className="text-caption absolute inset-0 grid place-items-center p-4 text-center text-room-ink-2">
            {camera === "blocked" ? "Camera not available. You can still join. The camera is optional." : "Camera preview appears here"}
          </div>
        )}
      </div>

      {mic !== "unknown" && <DeviceList mic={mic} level={devices.level} heardSound={devices.heardSound} speakerTested={devices.speakerTested} onTestSpeaker={devices.testSpeaker} />}

      <div ref={deviceMsg} tabIndex={-1} role="status" className="outline-none">
        {error ? (
          <ReloadNote message={error} stale={stale} className="mt-6" />
        ) : mic === "blocked" ? (
          <div className="mt-6">
            <Note tier="attention">
              We cannot use your microphone. Allow microphone access in your browser settings, then try again.{" "}
              <button type="button" className="font-semibold underline" onClick={devices.enable}>
                Try again
              </button>
            </Note>
          </div>
        ) : mic === "ok" && !sttSupported ? (
          <div className="mt-6">
            <Note tier="attention">
              This browser cannot turn your speech into text, so you cannot take the interview here. Open this link in Chrome, Edge or Safari.
            </Note>
          </div>
        ) : voiceReady ? (
          <p className="mt-6 flex items-center gap-2 font-medium text-ok">
            <Icon name="check" size={20} />
            Your microphone works. You can join the interview.
          </p>
        ) : null}
      </div>

      <div className="mt-6 flex flex-col gap-3">
        {mic === "unknown" ? (
          <Button
            type="button"
            variant="primary"
            icon="mic"
            className="w-full sm:w-auto sm:self-start"
            onClick={async () => {
              await devices.enable();
              setEnabledByUser((n) => n + 1);
            }}
          >
            Turn on camera and microphone
          </Button>
        ) : (
          <Button ref={joinButton} type="button" variant="primary" className="w-full sm:w-auto sm:self-start" loading={joining} disabled={!voiceReady} describedBy={joinWhy ? "join-why" : undefined} onClick={join}>
            {joining ? "Joining…" : "Join interview"}
          </Button>
        )}
        {joinWhy && <Help id="join-why">{joinWhy}</Help>}
      </div>

      <CannotSpeak config={config} />

      <p className="text-caption mt-6 text-ink-3">{W.JOIN_ONCE}</p>
    </CandidateShell>
  );
}
