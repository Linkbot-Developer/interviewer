"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Help } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { rms } from "@/lib/voice/audio";
import { browserSttAvailable, serverSttAvailable } from "@/lib/voice/stt";
import { DEFAULT_PARTS_OPEN, NoticeParts } from "./notice-parts";
import { RichText } from "./rich";
import { BackLink, CandidateShell } from "./shell";
import { StageBlock, StageDateBlock } from "./stage-view";
import type { CandidateConfig, JoinResult } from "./types";
import * as W from "./wording";

type Device = "unknown" | "ok" | "blocked";

export function Lobby({
  config,
  onJoined,
  onUnavailable,
}: {
  config: CandidateConfig;
  onJoined: (result: JoinResult) => void;
  onUnavailable: (kind: "expired" | "used" | "invalid") => void;
}) {
  const [step, setStepState] = useState<"notice" | "devices">("notice");
  // Focus follows the candidate to the new step, but is left alone when the page first loads.
  const moved = useRef(false);
  const setStep = (next: "notice" | "devices") => {
    moved.current = true;
    setStepState(next);
  };
  // The heading is focused once per step change, from an effect: a ref callback would run on
  // every render (the microphone meter re-renders constantly) and keep pulling focus back.
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const focusStep = stepHeading;
  useEffect(() => {
    document.title = step === "notice" ? "Before you start" : "Device check";
    if (moved.current) stepHeading.current?.focus();
  }, [step]);
  const [consent, setConsent] = useState(false);
  // Which notice parts are open lives here, not in NoticeParts, so Back from the device check returns to the same parts (approved-wording Q1.6).
  const [partsOpen, setPartsOpen] = useState<boolean[]>(DEFAULT_PARTS_OPEN);
  const deviceMsg = useRef<HTMLDivElement>(null);
  const joinButton = useRef<HTMLButtonElement>(null);
  const [asked, setAsked] = useState(false);
  const askedMsg = useRef<HTMLParagraphElement>(null);
  // After the candidate turns devices on, the button they pressed is gone: focus goes to the
  // Join button once it is enabled, or to the message that explains what went wrong.
  const [enabledByUser, setEnabledByUser] = useState(0);
  useEffect(() => {
    if (asked) askedMsg.current?.focus();
  }, [asked]);
  async function askToType() {
    setError(null);
    try {
      const res = await fetch("/api/interview/adjustment", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: config.token }) });
      if (!res.ok) throw new Error();
      setAsked(true);
    } catch {
      setError("The request could not be sent. Please contact the recruiter directly.");
    }
  }
  const [camera, setCamera] = useState<Device>("unknown");
  const [mic, setMic] = useState<Device>("unknown");
  const [level, setLevel] = useState(0);
  const [heardSound, setHeardSound] = useState(false);
  const [speakerTested, setSpeakerTested] = useState(false);
  const [sttSupported, setSttSupported] = useState(true);
  useEffect(() => {
    if (enabledByUser === 0) return;
    const join = joinButton.current;
    if (join && join.getAttribute("aria-disabled") !== "true") join.focus();
    else deviceMsg.current?.focus();
  }, [enabledByUser, mic, sttSupported]);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The notice changed after this page loaded: nothing was used up, and the candidate has to read the new one.
  const [stale, setStale] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const handedOver = useRef(false);

  useEffect(() => {
    setSttSupported(browserSttAvailable() || (config.caps.serverStt && serverSttAvailable()));
    return () => {
      // Release the camera and mic if the candidate leaves without joining.
      if (!handedOver.current) {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        void ctxRef.current?.close();
      }
    };
  }, [config.caps.serverStt]);

  const audioContext = () => (ctxRef.current ??= new AudioContext());

  const enabling = useRef(false);
  // A double click would otherwise open a second camera stream whose tracks are never stopped.
  async function enableDevices() {
    if (enabling.current) return;
    enabling.current = true;
    try {
      await enableDevicesOnce();
    } finally {
      enabling.current = false;
    }
  }

  async function enableDevicesOnce() {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamera("blocked");
      setMic("blocked");
      return;
    }
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { width: 640, height: 360 } });
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true }); // microphone only
      } catch {
        stream = null;
      }
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = stream;
    setCamera(stream?.getVideoTracks().length ? "ok" : "blocked");
    setMic(stream?.getAudioTracks().length ? "ok" : "blocked");
    if (!stream) return;
    if (videoRef.current) videoRef.current.srcObject = stream;
    if (stream.getAudioTracks().length) {
      const ctx = audioContext();
      await ctx.resume();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const scratch = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      const tick = () => {
        if (handedOver.current || streamRef.current !== stream) return;
        const v = Math.min(1, rms(analyser, scratch) * 6);
        setLevel(v);
        if (v > 0.15) setHeardSound(true);
        requestAnimationFrame(tick);
      };
      tick();
    }
  }

  async function testSpeaker() {
    const ctx = audioContext();
    await ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 523;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.65);
    setSpeakerTested(true);
  }

  async function join(mode: "voice" | "text") {
    setJoining(true);
    setError(null);
    // Created inside the click so the browser allows audio playback later.
    const ctx = audioContext();
    void ctx.resume();
    try {
      const res = await fetch("/api/interview/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: config.token, consent: true, mode, noticeVersion: config.noticeVersion }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 410) return onUnavailable(/expired/i.test(data.error ?? "") ? "expired" : /used/i.test(data.error ?? "") ? "used" : "invalid");
        if (res.status === 409) setStale(true);
        setError(data.error ?? "The interview could not be started. Please try again.");
        return;
      }
      handedOver.current = true;
      if (mode === "text") {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        onJoined({ mode, stream: null, audioContext: ctx });
      } else {
        onJoined({ mode, stream: streamRef.current, audioContext: ctx });
      }
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
    } finally {
      setJoining(false);
    }
  }

  const voiceReady = mic === "ok" && sttSupported;
  const ctx: W.Ctx = { agency: config.agencyName, days: config.retentionDays, contact: config.privacyContact, recorded: config.recorded };
  const joinWhy = mic !== "unknown" && !voiceReady && !joining ? "You can join when your microphone works." : null;
  const hello = config.firstName ? `Hello ${config.firstName}. ` : "";

  if (step === "notice") {
    return (
      <CandidateShell config={config} step={1}>
        {/* The hero: what this is, in one title and one sentence. A stage link names the stage and its date instead (stages spec 2.9). */}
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
            <StageDateBlock config={config} stage={config.stage} />
          </>
        ) : (
          <>
            <h1 className="text-title1">{config.jobTitle}</h1>
            <p className="mt-3 text-ink-2">
              {hello}This is a {config.lengthMinutes}-minute interview in {config.languageLabel}. It has {config.roundCount} short parts. You can do it now, all at once.
            </p>
          </>
        )}

        <section aria-labelledby="ai-heading" className="mt-8">
          <h2 id="ai-heading" ref={focusStep} tabIndex={-1} className="text-title3 outline-none">
            {W.AI_HEADING}
          </h2>
          <p className="mt-2 text-ink-2">{W.AI_INTRO}</p>
        </section>

        {/* The stage block is always open and above "In short" (approved R1). The page only renders this step while the stage is open (R6). */}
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
      <h1 ref={focusStep} tabIndex={-1} className="text-title2 outline-none">
        Check your camera and microphone
      </h1>
      <p className="mt-2 text-ink-2">{config.allowText ? "You can skip this and take the interview by typing." : "The interview is spoken, so a working microphone is needed."}</p>

      {/* One test per view: first the permission (the tile waits), then the microphone. The tile is always here, so the stream has somewhere to play. */}
      <div className="relative mt-6 aspect-video overflow-hidden rounded-card bg-room">
        <video ref={videoRef} autoPlay playsInline muted className={`size-full -scale-x-100 object-cover ${camera === "ok" ? "" : "hidden"}`} />
        {camera !== "ok" && (
          <div className="text-caption absolute inset-0 grid place-items-center p-4 text-center text-room-ink-2">
            {camera === "blocked" ? "Camera not available. You can still join. The camera is optional." : "Camera preview appears here"}
          </div>
        )}
      </div>

      {mic !== "unknown" && (
        <ul className="mt-6 divide-y divide-rule">
          <li className="py-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-callout inline-flex items-center gap-2">
                <Icon name="mic" size={20} />
                Microphone
              </span>
              <DeviceState state={mic} />
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-rule" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
              <div className="h-full bg-ok transition-[width] duration-100 motion-reduce:transition-none" style={{ width: `${Math.round(level * 100)}%` }} />
            </div>
            <p role="status" className="text-caption mt-1 min-h-5 text-ink-3">
              {mic === "ok" ? (heardSound ? "We can hear you." : "Say something to test it.") : ""}
            </p>
          </li>
          <li className="flex items-center justify-between gap-3 py-3">
            <span className="text-callout inline-flex items-center gap-2">
              <Icon name="vol" size={20} />
              Speakers (optional)
            </span>
            <Button type="button" onClick={testSpeaker}>
              {speakerTested ? "Play again" : "Play test sound"}
            </Button>
          </li>
        </ul>
      )}

      {/* One message at a time. An error (a failed join, a changed notice) comes before a device problem, which comes before the good news. */}
      <div ref={deviceMsg} tabIndex={-1} role="status" className="outline-none">
        {error ? (
          <div className="mt-6 space-y-3">
            <Note tier="problem">{error}</Note>
            {stale && (
              <Button type="button" variant="primary" onClick={() => window.location.reload()}>
                Reload this page
              </Button>
            )}
          </div>
        ) : mic === "blocked" ? (
          <div className="mt-6">
            <Note tier="attention">
              We cannot use your microphone. Allow microphone access in your browser settings, then try again{config.allowText ? ", or join in text-only mode" : ""}.{" "}
              <button type="button" className="font-semibold underline" onClick={enableDevices}>
                Try again
              </button>
            </Note>
          </div>
        ) : mic === "ok" && !sttSupported ? (
          <div className="mt-6">
            <Note tier="attention">
              This browser cannot turn your speech into text, so you cannot take the interview here. {config.allowText ? "Use text-only mode, or open" : "Open"} this link in Chrome, Edge or Safari.
            </Note>
          </div>
        ) : voiceReady ? (
          <p className="mt-6 flex items-center gap-2 font-medium text-ok">
            <Icon name="check" size={20} />
            Your microphone works. You can join the interview.
          </p>
        ) : null}
      </div>

      {/* One primary, full width on a phone. The way back is at the top; the optional way around (typing) is quieter and underneath. */}
      <div className="mt-6 flex flex-col gap-3">
        {mic === "unknown" ? (
          <Button
            type="button"
            variant="primary"
            icon="mic"
            className="w-full sm:w-auto sm:self-start"
            onClick={async () => {
              await enableDevices();
              setEnabledByUser((n) => n + 1);
            }}
          >
            Turn on camera and microphone
          </Button>
        ) : (
          <Button ref={joinButton} type="button" variant="primary" className="w-full sm:w-auto sm:self-start" loading={joining} disabled={!voiceReady} describedBy={joinWhy ? "join-why" : undefined} onClick={() => join("voice")}>
            {joining ? "Joining…" : "Join interview"}
          </Button>
        )}
        {joinWhy && <Help id="join-why">{joinWhy}</Help>}
        {config.allowText && (
          <Button type="button" variant="quiet" className="w-full sm:w-auto sm:self-start" disabled={joining} onClick={() => join("text")}>
            Join in text-only mode
          </Button>
        )}
      </div>

      {!config.allowText && (
        <section aria-labelledby="cannot-speak" className="mt-8">
          <h2 id="cannot-speak" className="text-callout">
            If you cannot answer by speaking
          </h2>
          <p className="mt-2 text-ink-2">
            You can ask to answer by typing instead.{" "}
            {config.privacyContact ? (
              <>
                You can also contact {config.agencyName}: <RichText value={[{ strong: config.privacyContact }]} mailto />.
              </>
            ) : (
              <>You can also contact the recruiter at {config.agencyName} who sent you this link.</>
            )}
          </p>
          {asked ? (
            <p ref={askedMsg} tabIndex={-1} role="status" className="mt-3 font-medium outline-none">
              Request sent. The recruiter has been told. When they allow it, open this same link again. Your link has not been used.
            </p>
          ) : (
            <div className="mt-3">
              <Button type="button" onClick={askToType}>
                Ask to answer by typing
              </Button>
            </div>
          )}
        </section>
      )}

      <p className="text-caption mt-6 text-ink-3">{W.JOIN_ONCE}</p>
    </CandidateShell>
  );
}

function DeviceState({ state }: { state: Device }) {
  if (state === "ok")
    return (
      <span className="text-caption inline-flex items-center gap-1 font-medium text-ok">
        <Icon name="check" size={16} />
        Working
      </span>
    );
  if (state === "blocked")
    return (
      <span className="text-caption inline-flex items-center gap-1 font-medium text-problem">
        <Icon name="alert" size={16} />
        Not available
      </span>
    );
  return (
    <span className="text-caption inline-flex items-center gap-1 font-medium text-ink-3">
      <Icon name="info" size={16} />
      Not checked
    </span>
  );
}
