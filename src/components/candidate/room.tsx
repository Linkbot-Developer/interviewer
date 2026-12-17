"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { mountAvatar, type AvatarProvider } from "@/lib/avatar";
import type { PublicState } from "@/lib/interview/state";
import { sleep } from "@/lib/sleep";
import { SpeechQueue, createSentenceSplitter } from "@/lib/voice/speaker";
import { InterviewRecorder, warnOnLeave } from "@/lib/recording/recorder";
import { micLevel } from "@/lib/voice/audio";
import { ServerStt, serverSttAvailable } from "@/lib/voice/server-stt";
import { AdaptiveStt, endOfSpeechMs, type SttEngine } from "@/lib/voice/stt";
import { WebSpeechStt, browserSttAvailable } from "@/lib/voice/web-speech-stt";
import { WithdrawButton } from "./flow";
import { openMedia } from "./open-media";
import { MicAlert, OfflineOverlay, type Blocked } from "./room-alerts";
import { RoomHeader } from "./room-header";
import { Captions, EndConfirm, EndControl, MicMeter, RoomToggle, SelfView, StatusPill } from "./room-parts";
import { report, watchSessionSignals } from "./room-signals";
import { avatarState, roomView, speakingMoment, withHeard, withText, withVoiced, type Moment, type Phase } from "./room-view";
import { platformLine } from "./stage-map";
import { lineChunks, type TurnEvent } from "./turn-stream";
import type { CandidateConfig, JoinResult } from "./types";
import * as W from "./wording";

type TurnBody = { kind: "answer"; text: string; durationMs?: number; source: "voice"; replyTo?: number; receipt?: string } | { kind: "continue" };
type StateResponse = { status: string; endedReason: string | null; state: PublicState; demo: boolean; turns: { seq: number; role: "interviewer" | "candidate"; text: string }[] };

const LONG_SILENCE_MS = 45_000;
const HEARTBEAT_MS = 10_000;
/** The start of the sentence the server sends when it refuses a receipt (ReceiptRejected, engine.ts). */
const RECEIPT_REFUSED = "That recording can no longer be used";
const TURN_STALL_MS = 45_000;

/** Opens the room, or after a page reload asks for a click to reopen the microphone and audio first. */
export function MeetingRoom({
  config,
  join,
  brand,
  onEnded,
}: {
  config: CandidateConfig;
  join: JoinResult | null;
  brand: React.ReactNode;
  onEnded: (reason: string | null) => void;
}) {
  const [session, setSession] = useState<JoinResult | null>(join);
  const [rejoinError, setRejoinError] = useState<string | null>(null);

  const rejoining = useRef(false);
  async function rejoin() {
    if (rejoining.current) return;
    rejoining.current = true;
    setRejoinError(null);
    const audioContext = new AudioContext();
    void audioContext.resume();
    try {
      setSession({ stream: await openMedia(), audioContext });
    } catch {
      void audioContext.close().catch(() => {});
      rejoining.current = false;
      setRejoinError("We cannot use your microphone. Allow microphone access in your browser settings, then press Rejoin interview again.");
    }
  }

  if (!session) {
    return (
      <div className="grid min-h-dvh place-items-center bg-room px-6 text-room-ink">
        <div className="max-w-sm text-center">
          <div className="flex justify-center">{brand}</div>
          <h1 className="text-title2 mt-8">Your interview is still open</h1>
          <p className="mt-2 text-room-ink-2">{W.REJOIN}</p>
          <button type="button" className="ui-btn ui-btn-primary mt-6" onClick={rejoin}>Rejoin interview</button>
          {rejoinError && <p role="alert" className="text-caption mt-3 text-room-warn">{rejoinError}</p>}
        </div>
      </div>
    );
  }
  return <Room config={config} session={session} brand={brand} onEnded={onEnded} />;
}

function Room({ config, session, brand, onEnded }: { config: CandidateConfig; session: JoinResult; brand: React.ReactNode; onEnded: (reason: string | null) => void }) {
  const hasCamera = session.stream.getVideoTracks().length > 0;

  const [moment, setMoment] = useState<Moment>({ phase: "connecting" });
  const [pub, setPub] = useState<PublicState | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [muted, setMuted] = useState(false);
  const [cameraOn, setCameraOn] = useState(hasCamera);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [soundOn, setSoundOn] = useState(true);
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const demo = !config.caps.ai;
  const [confirmEnd, setConfirmEnd] = useState(false);
  const replyRef = useRef("");

  const tileRef = useRef<HTMLDivElement>(null);
  const avatarRef = useRef<AvatarProvider | null>(null);
  const sttRef = useRef<SttEngine | null>(null);
  const queueRef = useRef<SpeechQueue | null>(null);
  const recorderRef = useRef<InterviewRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const pendingRef = useRef<TurnBody | null>(null);
  const turnGen = useRef(0);
  const turnAbort = useRef<AbortController | null>(null);
  const conflicts = useRef(0);
  const questionSeq = useRef<number | undefined>(undefined);
  const live = useRef({ phase: "connecting" as Phase, muted: false, blocked: false, soundOn: true, offline: false, ended: false, busy: false });
  const silenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchor = useRef({ serverMs: 0, at: 0 });
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const enter = useCallback((next: Moment) => {
    live.current.phase = next.phase;
    setMoment(next);
    avatarRef.current?.setState(avatarState(next.phase));
  }, []);

  const clearSilence = () => {
    if (silenceTimer.current) clearTimeout(silenceTimer.current);
    silenceTimer.current = null;
  };

  /** Stops whatever the current turn is doing. */
  const cancelTurn = () => {
    turnGen.current += 1;
    turnAbort.current?.abort();
  };

  /** Stops the turn, listening, speech, the avatar and the recorder; returns the recorder's last upload. */
  const tearDown = () => {
    cancelTurn();
    clearSilence();
    sttRef.current?.destroy();
    queueRef.current?.cancel();
    avatarRef.current?.destroy();
    const saving = recorderRef.current?.finish();
    recorderRef.current = null;
    return saving;
  };

  const finish = useCallback((reason: string | null) => {
    if (live.current.ended) return;
    live.current.ended = true;
    const saving = tearDown();
    setRecording(false);
    session.stream.getTracks().forEach((t) => t.stop());
    void (saving ?? Promise.resolve()).finally(() => session.audioContext.close().catch(() => {}));
    enter({ phase: "ended" });
    onEndedRef.current(reason);
  }, [enter, session]);

  /** Stops listening until a reload brings the voice back, and clears the words not yet sent. */
  const block = useCallback((why: Blocked) => {
    live.current.blocked = true;
    setBlocked(why);
    sttRef.current?.stop();
    setMoment((m) => withHeard(m, ""));
    clearSilence();
  }, []);

  const listen = useCallback(() => {
    enter({ phase: "listening", heard: "", question: replyRef.current });
    clearSilence();
    if (live.current.blocked) return;
    const silenceMs = (LONG_SILENCE_MS * config.timeFactor) / 100;
    silenceTimer.current = setTimeout(() => report("long_silence", `no answer for ${Math.round(silenceMs / 1000)}s after the question`), silenceMs);
    if (!live.current.muted) sttRef.current?.start();
  }, [enter, config.timeFactor]);

  const syncClock = (state: PublicState) => {
    anchor.current = { serverMs: state.elapsedMs, at: Date.now() };
    setElapsed(state.elapsedMs);
    setPub(state);
  };

  const headingRef = useRef<HTMLHeadingElement>(null);
  const endButton = useRef<HTMLButtonElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  const warnedTime = useRef(false);
  useEffect(() => {
    const totalMs = pub?.totalMs ?? config.lengthMinutes * 60_000;
    if (warnedTime.current || !totalMs || elapsed < totalMs - 2 * 60_000 || elapsed >= totalMs) return;
    warnedTime.current = true;
    setNotice("About 2 minutes of the planned time are left. Finish your answer. Then Anna will ask the closing question.");
  }, [elapsed, pub, config.lengthMinutes]);

  const resumeRef = useRef<() => Promise<void>>(async () => {});

  /** Shows the reconnect overlay and polls the heartbeat until the server answers, then resumes the interview. */
  const goOffline = useCallback(() => {
    if (live.current.offline || live.current.ended) return;
    live.current.offline = true;
    live.current.busy = false;
    cancelTurn();
    setOffline(true);
    sttRef.current?.stop();
    queueRef.current?.cancel();
    clearSilence();
    const retry = async () => {
      if (live.current.ended) return;
      try {
        const res = await fetch("/api/interview/heartbeat", { method: "POST" });
        if (res.status === 401) return finish("connection_lost");
        if (!res.ok) throw new Error("retry");
        live.current.offline = false;
        setOffline(false);
        setNotice("Reconnected. The interview continues from the last question.");
        requestAnimationFrame(() => headingRef.current?.focus());
        await resumeRef.current();
      } catch {
        setTimeout(retry, 3000);
      }
    };
    setTimeout(retry, 2000);
  }, [finish]);

  /** Sends one turn, streams Anna's reply into captions and speech, then listens for the next answer or ends the interview. */
  const runTurn = useCallback(async (body: TurnBody) => {
    if (live.current.ended || live.current.busy) return;
    live.current.busy = true;
    const gen = ++turnGen.current;
    const stale = () => gen !== turnGen.current;
    const abort = new AbortController();
    turnAbort.current = abort;
    let stall: ReturnType<typeof setTimeout> | undefined;
    const armStall = () => {
      clearTimeout(stall);
      stall = setTimeout(() => abort.abort(), TURN_STALL_MS);
    };
    clearSilence();
    sttRef.current?.stop();
    setNotice(null);
    enter({ phase: "thinking" });
    if (body.kind === "answer" && body.replyTo === undefined) body = { ...body, replyTo: questionSeq.current };
    pendingRef.current = body;

    let res: Response;
    try {
      armStall();
      res = await fetch("/api/interview/turn", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: abort.signal });
    } catch {
      clearTimeout(stall);
      return stale() ? undefined : goOffline();
    }
    if (stale()) return void clearTimeout(stall);
    const receiptRefused =
      res.status === 409 && body.kind === "answer" && !!body.receipt && (await res.clone().json().then((d: { error?: unknown }) => typeof d?.error === "string" && d.error.startsWith(RECEIPT_REFUSED), () => false));
    if (stale()) return void clearTimeout(stall);
    if (receiptRefused && body.kind === "answer") {
      clearTimeout(stall);
      live.current.busy = false;
      pendingRef.current = null;
      setNotice("We could not use that answer. Please say it again.");
      return listen();
    }
    if (res.status === 409 || res.status === 401) {
      clearTimeout(stall);
      conflicts.current += 1;
      await sleep(Math.min(8000, 800 * conflicts.current));
      if (stale()) return;
      live.current.busy = false;
      pendingRef.current = null;
      if (conflicts.current > 12) return goOffline();
      return resumeRef.current();
    }
    if (res.status === 429) {
      clearTimeout(stall);
      await sleep(5000);
      if (stale()) return;
      live.current.busy = false;
      return resumeRef.current();
    }
    if (!res.ok || !res.body) {
      clearTimeout(stall);
      return goOffline();
    }
    conflicts.current = 0;

    pendingRef.current = { kind: "continue" };
    enter(speakingMoment());
    let streamed = "";
    const queue = queueRef.current!;
    let signedSentences = 0;
    const splitter = createSentenceSplitter((sentence) => queue.enqueue(sentence));
    let end: { state: PublicState; demo: boolean; seq?: number } | null = null;
    try {
      for await (const lines of lineChunks(res.body)) {
        armStall();
        for (const raw of lines) {
          const event = JSON.parse(raw) as TurnEvent;
          if (event.t === "s") {
            signedSentences += 1;
            queue.enqueue(event.v, event.sig ? { seq: event.q, n: event.n, sig: event.sig } : undefined);
          } else if (event.t === "d") {
            streamed += event.v;
            const text = streamed;
            setMoment((m) => withText(m, text));
          } else if (event.t === "end") {
            end = event;
          } else {
            setNotice(event.message);
          }
        }
      }
    } catch {
      clearTimeout(stall);
      return stale() ? undefined : goOffline();
    }
    clearTimeout(stall);
    if (stale()) return;
    if (!end) return goOffline();
    if (signedSentences === 0 && streamed) {
      splitter.push(`${streamed} `);
      splitter.flush();
    }
    pendingRef.current = null;
    syncClock(end.state);
    questionSeq.current = end.seq;
    replyRef.current = streamed;
    setMoment((m) => withText(m, streamed, true));
    if (live.current.soundOn) await queue.drained();
    if (stale()) return;
    live.current.busy = false;
    if (live.current.ended || live.current.offline) return;
    if (end.state.done) {
      if (!live.current.soundOn) await sleep(8000);
      return finish("completed");
    }
    listen();
  }, [finish, enter, goOffline, listen]);

  /** Reads where the interview stands, then resends an answer the server never got or asks it to continue. */
  resumeRef.current = useCallback(async () => {
    let data: StateResponse;
    try {
      const res = await fetch("/api/interview/state", { cache: "no-store" });
      if (res.status === 401) return finish("connection_lost");
      if (!res.ok) throw new Error("state");
      data = (await res.json()) as StateResponse;
    } catch {
      return goOffline();
    }
    syncClock(data.state);
    if (data.status !== "started") return finish(data.endedReason);
    const last = data.turns[data.turns.length - 1];
    const pending = pendingRef.current;
    if (pending?.kind === "answer" && last?.role === "interviewer" && (pending.replyTo === undefined || pending.replyTo === last.seq)) return runTurn(pending);
    return runTurn({ kind: "continue" });
  }, [finish, goOffline, runTurn]);

  useEffect(() => {
    document.title = "Interview in progress";
    const state = live.current;
    let cancelled = false;
    queueRef.current = new SpeechQueue({
      avatar: () => avatarRef.current,
      serverTts: config.caps.serverTts,
      lang: config.language,
      soundOn: () => state.soundOn,
      onSentenceStart: (text) => setMoment((m) => withVoiced(m, text)),
      record: () => recorderRef.current,
    });
    if (config.recorded && !recorderRef.current) {
      recorderRef.current = InterviewRecorder.create(session.audioContext, session.stream);
      setRecording(Boolean(recorderRef.current));
    }
    window.addEventListener("beforeunload", warnOnLeave);

    const handlers = {
      onInterim: (text: string) => setMoment((m) => withHeard(m, text)),
      onSpeechStart: clearSilence,
      onFinal: (text: string, durationMs: number, receipt?: string) => void runTurn({ kind: "answer", text, durationMs, source: "voice", receipt }),
      onRetry: (message: string) => {
        setNotice(message);
        setMoment((m) => withHeard(m, ""));
        setTimeout(() => {
          if (live.current.phase === "listening" && !live.current.blocked && !live.current.muted) sttRef.current?.start();
        }, 1500);
      },
      onError: () => block("recognition"),
    };
    const { stream, audioContext: ctx } = session;
    const pauseMs = endOfSpeechMs(config.timeFactor);
    const server = config.caps.serverStt && serverSttAvailable() ? () => new ServerStt(stream, ctx, handlers, pauseMs) : null;
    if (browserSttAvailable()) {
      const { level } = micLevel(ctx, stream, 1024);
      sttRef.current = new AdaptiveStt((onUnusable) => new WebSpeechStt(config.language, handlers, { level, onUnusable, pauseMs }), server);
    } else if (server) sttRef.current = server();
    else block("recognition");
    const videoTrack = stream.getVideoTracks()[0];
    const onCameraEnded = () => {
      setCameraOn(false);
      report("camera_off", "camera stopped");
    };
    videoTrack?.addEventListener("ended", onCameraEnded);
    const audioTrack = stream.getAudioTracks()[0];
    const onMicEnded = () => block("microphone");
    audioTrack?.addEventListener("ended", onMicEnded);

    const boot = setTimeout(async () => {
      if (!tileRef.current) return;
      const avatar = await mountAvatar(config.caps.avatar, tileRef.current, { audioContext: session.audioContext }, (fallback) => {
        avatarRef.current = fallback;
        setNotice("The video avatar is unavailable right now, so an animated portrait is shown instead. The interview is otherwise unchanged.");
      });
      if (cancelled) return avatar.destroy();
      avatarRef.current = avatar;
      await resumeRef.current();
    }, 0);

    return () => {
      cancelled = true;
      clearTimeout(boot);
      videoTrack?.removeEventListener("ended", onCameraEnded);
      audioTrack?.removeEventListener("ended", onMicEnded);
      void tearDown();
      avatarRef.current = null;
      window.removeEventListener("beforeunload", warnOnLeave);
      state.busy = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const beat = setInterval(async () => {
      if (live.current.ended || live.current.offline) return;
      try {
        const res = await fetch("/api/interview/heartbeat", { method: "POST" });
        if (res.status === 401) return finish("connection_lost");
        if (!res.ok) throw new Error("heartbeat");
        const data = (await res.json()) as { status: string };
        if (data.status !== "started" && !live.current.busy) await resumeRef.current();
      } catch {
        goOffline();
      }
    }, HEARTBEAT_MS);
    const clock = setInterval(() => {
      if (!live.current.offline && anchor.current.at) setElapsed(anchor.current.serverMs + (Date.now() - anchor.current.at));
    }, 1000);
    const unwatch = watchSessionSignals(() => live.current.ended);
    const onOffline = () => goOffline();
    window.addEventListener("offline", onOffline);
    return () => {
      clearInterval(beat);
      clearInterval(clock);
      window.removeEventListener("offline", onOffline);
      unwatch();
    };
  }, [finish, goOffline]);

  const toggleMute = () => {
    const next = !muted;
    live.current.muted = next;
    setMuted(next);
    session.stream.getAudioTracks().forEach((t) => (t.enabled = !next));
    if (next) {
      sttRef.current?.stop();
      setMoment((m) => withHeard(m, ""));
    } else if (live.current.phase === "listening" && !live.current.blocked) sttRef.current?.start();
  };
  const toggleCamera = () => {
    const next = !cameraOn;
    setCameraOn(next);
    session.stream.getVideoTracks().forEach((t) => (t.enabled = next));
    if (!next) report("camera_off", "turned off by candidate");
  };
  const toggleSound = () => {
    const next = !soundOn;
    live.current.soundOn = next;
    setSoundOn(next);
    if (!next) queueRef.current?.cancel();
    else void session.audioContext.resume();
  };
  const endInterview = async () => {
    try {
      await fetch("/api/interview/end", { method: "POST" });
    } catch {}
    finish("candidate_ended");
  };

  const rounds = pub?.rounds ?? [];
  const parts = rounds.length ? rounds : Array.from({ length: config.roundCount }, () => ({ title: "" }));
  const view = roomView(moment, { muted, blocked: blocked !== null, soundOn });
  const micAlert = moment.phase === "connecting" ? null : blocked;
  const speaking = moment.phase === "speaking";
  const keepGoing = () => {
    setConfirmEnd(false);
    requestAnimationFrame(() => endButton.current?.focus());
  };

  return (
    <div className="flex min-h-dvh flex-col bg-room text-room-ink">
      {offline && <OfflineOverlay />}
      <RoomHeader
        brand={brand}
        offline={offline}
        recording={recording}
        elapsed={elapsed}
        total={pub?.totalMs ?? config.lengthMinutes * 60_000}
        parts={parts}
        roundIndex={pub?.roundIndex ?? 0}
        demo={demo}
      />

      <main className="flex min-h-0 flex-1 flex-col" inert={offline}>
        <h1 ref={headingRef} tabIndex={-1} className="sr-only">Interview with Anna, the AI interviewer, for {config.jobTitle}</h1>
        <div className="flex min-h-48 flex-1 px-3 pt-3 sm:px-6 sm:pt-4 [@media(max-height:420px)]:min-h-32 [@media(max-height:420px)]:pt-1">
          <section aria-label="Interviewer video" className={`relative mx-auto min-h-0 w-full max-w-6xl flex-1 overflow-hidden rounded-card bg-room-tile ring-2 transition-shadow duration-200 ease-out ${speaking ? "ring-accent-on-dark" : "ring-transparent"}`}>
            <div ref={tileRef} className="absolute inset-0" />
            <div className="text-caption absolute bottom-3 left-3 flex items-center gap-2 rounded-pill bg-room/80 px-3 py-1 font-medium">
              <span className={`size-2 rounded-full ${speaking ? "bg-accent-on-dark" : "bg-room-edge"}`} aria-hidden />
              Anna · AI interviewer
            </div>
            <div className={`absolute right-3 bottom-3 aspect-[3/4] w-24 overflow-hidden rounded-control bg-room-quiet ring-2 transition-shadow duration-200 ease-out sm:aspect-video sm:w-44 lg:w-56 ${view.meter ? "ring-room-ink/80" : "ring-room/70"}`}>
              <SelfView stream={session.stream} cameraOn={cameraOn && hasCamera} name={config.firstName} muted={muted} />
            </div>
          </section>
        </div>

        <section aria-label="Live captions" className="px-4 pt-4 sm:px-6 [@media(max-height:420px)]:pt-1">
          <div className="mx-auto flex max-w-3xl flex-col items-center">
            <StatusPill status={view.status}>{view.meter && <MicMeter stream={session.stream} audioContext={session.audioContext} />}</StatusPill>
            <Captions view={view} lang={config.language} />
            <p className="sr-only" aria-live="polite" lang={config.language}>
              {view.announce}
            </p>
          </div>
          {notice && !micAlert && (
            <p className="mx-auto mt-3 max-w-3xl rounded-control bg-room-warn/10 px-4 py-3 text-center text-room-warn" role="status">
              {notice}
            </p>
          )}
        </section>

        {micAlert && <MicAlert why={micAlert} config={config} />}
      </main>

      <footer inert={offline} className="relative px-3 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-6 [@media(max-height:420px)]:pt-1 [@media(max-height:420px)]:pb-1">
        {confirmEnd && (
          <EndConfirm onKeepGoing={keepGoing} onEnd={endInterview}>
            <WithdrawButton dark stages={Boolean(config.stage)} token={config.token} platformLine={platformLine(config)} onDone={() => finish("withdrawn")} />
          </EndConfirm>
        )}
        <div className="flex items-start justify-center gap-2 sm:gap-4">
          <div role="group" aria-label="Room controls" className="flex items-start gap-2 sm:gap-4">
            <RoomToggle kind="mic" pressed={muted} onClick={toggleMute} />
            {hasCamera && <RoomToggle kind="camera" pressed={!cameraOn} onClick={toggleCamera} />}
            <RoomToggle kind="sound" pressed={!soundOn} onClick={toggleSound} />
          </div>
          <span aria-hidden className="mx-1 mt-2 h-8 w-px bg-room-quiet sm:mx-2 sm:mt-3" />
          <EndControl open={confirmEnd} onClick={() => (confirmEnd ? keepGoing() : setConfirmEnd(true))} buttonRef={endButton} />
        </div>
      </footer>
    </div>
  );
}
