"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { mountAvatar, type AvatarProvider } from "@/lib/avatar";
import { formatClock } from "@/lib/format";
import type { PublicState } from "@/lib/interview/state";
import { SpeechQueue, createSentenceSplitter } from "@/lib/voice/speaker";
import { InterviewRecorder, warnOnLeave } from "@/lib/recording/recorder";
import { rms } from "@/lib/voice/audio";
import { AdaptiveStt, ServerStt, WebSpeechStt, browserSttAvailable, endOfSpeechMs, serverSttAvailable, type SttEngine } from "@/lib/voice/stt";
import { WithdrawButton } from "./flow";
import { Captions, EndConfirm, EndControl, MicMeter, RoomIcon, RoomToggle, SelfView, StatusPill } from "./room-parts";
import { avatarState, roomView, speakingMoment, withHeard, withText, withVoiced, type Moment, type Phase } from "./room-view";
import { shortcutLabel } from "./session-keys";
import { platformLine } from "./stage-map";
import type { CandidateConfig, JoinResult } from "./types";
import * as W from "./wording";

type TurnBody = { kind: "answer"; text: string; durationMs?: number; source: "voice"; replyTo?: number; receipt?: string } | { kind: "continue" };
type StateResponse = { status: string; endedReason: string | null; state: PublicState; demo: boolean; turns: { seq: number; role: "interviewer" | "candidate"; text: string }[] };

const LONG_SILENCE_MS = 45_000;
const HEARTBEAT_MS = 10_000;
/** The start of the sentence the server sends when it refuses a receipt (ReceiptRejected, engine.ts); other 409s are turn conflicts. */
const RECEIPT_REFUSED = "That recording can no longer be used";
/** No reply text for this long means the connection is treated as lost. */
const TURN_STALL_MS = 45_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Signal = "tab_hidden" | "window_blur" | "paste" | "copy" | "shortcut" | "typed_text" | "extra_display" | "long_silence" | "camera_off";
const report = (type: Signal, detail?: string, count?: number) =>
  void fetch("/api/interview/events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, detail, count }), keepalive: true }).catch(() => {});

/** Why the candidate cannot answer. There is no other way to answer than speaking, so each says how to get the voice working again. */
const BLOCKED = {
  microphone: { title: "Your microphone stopped working.", fix: "Check that it is connected and that this page may use it, then reload this page: the interview continues where it stopped." },
  recognition: { title: "Your speech cannot be turned into text here.", fix: "Check your internet connection and that this page may use your microphone, then reload this page: the interview continues where it stopped." },
} as const;
type Blocked = keyof typeof BLOCKED;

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
  // After a page reload the browser needs a click before it will play audio or reopen the microphone.
  const [session, setSession] = useState<JoinResult | null>(join);
  const [rejoinError, setRejoinError] = useState<string | null>(null);

  const rejoining = useRef(false);
  async function rejoin() {
    if (rejoining.current) return; // a second click must not open a second audio context and microphone
    rejoining.current = true;
    setRejoinError(null);
    const audioContext = new AudioContext();
    void audioContext.resume();
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { width: 640, height: 360 } });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      setSession({ stream, audioContext });
    } catch {
      // The interview is answered by voice only, so the room does not open without a microphone. The candidate can try again.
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

  // One value for where the conversation is and the words that belong to it (room-view.ts). Entering a phase replaces it whole.
  const [moment, setMoment] = useState<Moment>({ phase: "connecting" });
  const [pub, setPub] = useState<PublicState | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [muted, setMuted] = useState(false);
  const [cameraOn, setCameraOn] = useState(hasCamera);
  // Answers are spoken only. When the microphone or speech recognition fails, the candidate is told how to fix it.
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [soundOn, setSoundOn] = useState(true);
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const demo = !config.caps.ai;
  const [confirmEnd, setConfirmEnd] = useState(false);
  // The last complete reply: the question the candidate is answering. A listening phase keeps it for screen readers, and on screen when the sound is off.
  const replyRef = useRef("");

  const tileRef = useRef<HTMLDivElement>(null);
  const avatarRef = useRef<AvatarProvider | null>(null);
  const sttRef = useRef<SttEngine | null>(null);
  const queueRef = useRef<SpeechQueue | null>(null);
  // Set only when the candidate agreed to a recorded interview (config.recorded) and this browser can record.
  const recorderRef = useRef<InterviewRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const pendingRef = useRef<TurnBody | null>(null);
  // Each turn gets a number; anything still running for an older turn stops when it changes.
  const turnGen = useRef(0);
  const turnAbort = useRef<AbortController | null>(null);
  const conflicts = useRef(0);
  // Number of the question on screen; sent with each answer so a stale tab cannot misfile one.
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

  const finish = useCallback((reason: string | null) => {
    if (live.current.ended) return;
    live.current.ended = true;
    turnGen.current += 1;
    turnAbort.current?.abort();
    clearSilence();
    sttRef.current?.destroy();
    queueRef.current?.cancel();
    avatarRef.current?.destroy();
    // The recorder is told to stop before the camera and microphone are released; its last piece then uploads in the
    // background (the closing page says so), and the audio context it mixes in closes once that piece is out.
    const saving = recorderRef.current?.finish();
    recorderRef.current = null;
    setRecording(false);
    session.stream.getTracks().forEach((t) => t.stop());
    void (saving ?? Promise.resolve()).finally(() => session.audioContext.close().catch(() => {}));
    enter({ phase: "ended" });
    onEndedRef.current(reason);
  }, [enter, session]);

  // The candidate cannot be heard: stop listening, and note no silence, until a reload brings the voice back.
  // Stopping drops the words not yet sent, so they leave the screen too.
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
    // A candidate with extra time gets the same share more before a silence is noted.
    const silenceMs = (LONG_SILENCE_MS * config.timeFactor) / 100;
    silenceTimer.current = setTimeout(() => report("long_silence", `no answer for ${Math.round(silenceMs / 1000)}s after the question`), silenceMs);
    if (!live.current.muted) sttRef.current?.start();
  }, [enter, config.timeFactor]);

  const syncClock = (state: PublicState) => {
    anchor.current = { serverMs: state.elapsedMs, at: Date.now() };
    setElapsed(state.elapsedMs);
    setPub(state);
  };

  // Focus moves once, when the thing appears. (An inline ref callback would run on every
  // render and pull focus back each time.)
  const headingRef = useRef<HTMLHeadingElement>(null);
  const endButton = useRef<HTMLButtonElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  useEffect(() => {
    if (offline) overlayRef.current?.focus();
  }, [offline]);

  // One warning before the planned time runs out, so the closing question is not a surprise.
  const warnedTime = useRef(false);
  useEffect(() => {
    const totalMs = pub?.totalMs ?? config.lengthMinutes * 60_000;
    if (warnedTime.current || !totalMs || elapsed < totalMs - 2 * 60_000 || elapsed >= totalMs) return;
    warnedTime.current = true;
    setNotice("About 2 minutes of the planned time are left. Finish your answer. Then Anna will ask the closing question.");
  }, [elapsed, pub, config.lengthMinutes]);

  // Declared through a ref so the reconnect loop and the turn runner can call each other.
  const resumeRef = useRef<() => Promise<void>>(async () => {});

  const goOffline = useCallback(() => {
    if (live.current.offline || live.current.ended) return;
    live.current.offline = true;
    live.current.busy = false;
    // Stops whatever the current turn was doing, so the reconnect cannot run a second turn beside it.
    turnGen.current += 1;
    turnAbort.current?.abort();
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
        // The overlay that held focus is gone; focus goes back to the top of the room.
        requestAnimationFrame(() => headingRef.current?.focus());
        await resumeRef.current();
      } catch {
        setTimeout(retry, 3000);
      }
    };
    setTimeout(retry, 2000);
  }, [finish]);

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
    // The server answers 409 both when it refuses the receipt and when the turn is busy or already answered.
    // Only a refused receipt means "this recording cannot be used"; the other conflicts take the wait-and-resync path below.
    const receiptRefused =
      res.status === 409 && body.kind === "answer" && !!body.receipt && (await res.clone().json().then((d: { error?: unknown }) => typeof d?.error === "string" && d.error.startsWith(RECEIPT_REFUSED), () => false));
    if (stale()) return void clearTimeout(stall);
    if (receiptRefused && body.kind === "answer") {
      // The receipt names one transcription of one question, and it expires. The same text is never sent again as if it
      // were still checked: the candidate says it again.
      clearTimeout(stall);
      live.current.busy = false;
      pendingRef.current = null;
      setNotice("We could not use that answer. Please say it again.");
      return listen();
    }
    if (res.status === 409 || res.status === 401) {
      clearTimeout(stall);
      // 409: the server is still working on the previous turn, or already has this answer.
      // Wait a little longer each time, then ask it where the interview stands.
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

    // The server has the answer now; if the stream breaks, ask it to continue instead of resending.
    pendingRef.current = { kind: "continue" };
    enter(speakingMoment());
    let streamed = "";
    const queue = queueRef.current!;
    // Sentences are spoken from the server's signed "s" events, which arrive while the reply streams. Only if a reply
    // carries none (an older server) is the text split here at the end, and then spoken by the browser's own voice.
    let signedSentences = 0;
    const splitter = createSentenceSplitter((sentence) => queue.enqueue(sentence));
    let end: { state: PublicState; demo: boolean; seq?: number } | null = null;
    try {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        armStall();
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const raw = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (!raw.trim()) continue;
          const event = JSON.parse(raw) as { t: "d"; v: string } | { t: "s"; v: string; n: number; q: number; sig?: string } | { t: "end"; state: PublicState; demo: boolean; seq?: number } | { t: "error"; message: string };
          if (event.t === "s") {
            signedSentences += 1;
            queue.enqueue(event.v, event.sig ? { seq: event.q, n: event.n, sig: event.sig } : undefined);
          } else if (event.t === "d") {
            streamed += event.v;
            // Kept even with the sound on: turning it off mid-reply shows the text received so far.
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
      // Time to read or hear the goodbye before the screen changes.
      if (!live.current.soundOn) await sleep(8000);
      return finish("completed");
    }
    listen();
  }, [finish, enter, goOffline, listen]);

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
    // An answer that never reached the server is sent again; otherwise the server replays or continues.
    if (pending?.kind === "answer" && last?.role === "interviewer" && (pending.replyTo === undefined || pending.replyTo === last.seq)) return runTurn(pending);
    return runTurn({ kind: "continue" });
  }, [finish, goOffline, runTurn]);

  // --- setup: avatar, speech queue, STT, first turn ---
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
    // Recorded interview: camera and both voices, from the moment the room opens.
    if (config.recorded && !recorderRef.current) {
      recorderRef.current = InterviewRecorder.create(session.audioContext, session.stream);
      setRecording(Boolean(recorderRef.current));
    }
    window.addEventListener("beforeunload", warnOnLeave);

    const handlers = {
      onInterim: (text: string) => setMoment((m) => withHeard(m, text)),
      onSpeechStart: clearSilence,
      // The pause that ended the answer is the whole signal, as in a conversation: the answer goes to Anna at once.
      onFinal: (text: string, durationMs: number, receipt?: string) => void runTurn({ kind: "answer", text, durationMs, source: "voice", receipt }),
      // A failed recording or transcription keeps the candidate on the microphone: say so, then listen again.
      onRetry: (message: string) => {
        setNotice(message);
        setMoment((m) => withHeard(m, ""));
        setTimeout(() => {
          if (live.current.phase === "listening" && !live.current.blocked && !live.current.muted) sttRef.current?.start();
        }, 1500);
      },
      // Recognition stopped for good (blocked, or its service is unreachable). The room says how to fix it; its own message is not shown.
      onError: () => block("recognition"),
    };
    const { stream, audioContext: ctx } = session;
    const pauseMs = endOfSpeechMs(config.timeFactor);
    const server = config.caps.serverStt && serverSttAvailable() ? () => new ServerStt(stream, ctx, handlers, pauseMs) : null;
    if (browserSttAvailable()) {
      // Arc and other Chromium forks have the browser recogniser but no speech service behind it: it fails or hears nothing.
      // The adaptive engine hands over to server transcription the first time that happens.
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const scratch = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      const probe = () => rms(analyser, scratch);
      sttRef.current = new AdaptiveStt((onUnusable) => new WebSpeechStt(config.language, handlers, { level: probe, onUnusable, pauseMs }), server);
    } else if (server) sttRef.current = server();
    else block("recognition");
    const videoTrack = stream.getVideoTracks()[0];
    const onCameraEnded = () => {
      setCameraOn(false);
      report("camera_off", "camera stopped");
    };
    videoTrack?.addEventListener("ended", onCameraEnded);
    // A microphone that is unplugged, or whose permission is taken back, ends its track.
    const audioTrack = stream.getAudioTracks()[0];
    const onMicEnded = () => block("microphone");
    audioTrack?.addEventListener("ended", onMicEnded);

    // Deferred so React's development double-mount does not start two interviews.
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
      // Leaving the room for any reason releases the microphone, camera and avatar.
      turnGen.current += 1;
      turnAbort.current?.abort();
      if (silenceTimer.current) clearTimeout(silenceTimer.current);
      sttRef.current?.destroy();
      queueRef.current?.cancel();
      avatarRef.current?.destroy();
      avatarRef.current = null;
      void recorderRef.current?.finish();
      recorderRef.current = null;
      window.removeEventListener("beforeunload", warnOnLeave);
      state.busy = false;
    };
    // Runs once per room; the session and config do not change while it is mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- heartbeat, clock, integrity signals ---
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

    // Session signals, all disclosed in the lobby. A web page can see that it lost focus,
    // not where the candidate went: other tabs, windows and applications are invisible to it.
    let awaySince: number | null = null;
    let awayKind: "tab_hidden" | "window_blur" = "window_blur";
    const away = () => {
      if (awaySince === null) awaySince = Date.now();
      // A hidden page means another tab or a minimised window; otherwise another window or app took focus.
      if (document.hidden) awayKind = "tab_hidden";
    };
    const back = () => {
      if (awaySince === null || document.hidden) return;
      const seconds = Math.round((Date.now() - awaySince) / 1000);
      awaySince = null;
      if (seconds >= 1 && !live.current.ended) report(awayKind, `away for ${seconds}s`);
      awayKind = "window_blur";
    };
    const onVisibility = () => (document.hidden ? away() : back());
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", away);
    window.addEventListener("focus", back);

    // Keys pressed on this page. The interview is spoken, so there is nothing to type.
    // Only how many keys, never which ones.
    let typedCount = 0;
    const flushTyped = () => {
      const count = typedCount;
      typedCount = 0;
      if (count > 0 && !live.current.ended) report("typed_text", undefined, count);
    };
    const typedTimer = setInterval(flushTyped, 5000);
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.repeat) return;
      const shortcut = shortcutLabel(e);
      if (shortcut) return report("shortcut", shortcut);
      // Zoom keys and screen-reader modifier combinations are not shortcuts (audit A-06): not reported, and not typing either.
      if ((e.ctrlKey || e.metaKey) && e.key.length === 1) return;
      if (e.key.length !== 1) return;
      // Space and Enter on a button operate the button; they are not typing.
      if (e.key === " " && (e.target as HTMLElement | null)?.closest("button, a, summary, [role=button]")) return;
      if (e.key.trim()) typedCount += 1;
      if (typedCount >= 150) flushTyped();
    };
    document.addEventListener("keydown", onKey, true);
    const onCopy = (e: ClipboardEvent) => report("copy", e.type);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCopy);
    const onPaste = (e: ClipboardEvent) => report("paste", `${e.clipboardData?.getData("text").length ?? 0} characters`);
    document.addEventListener("paste", onPaste);
    if ((window.screen as Screen & { isExtended?: boolean }).isExtended === true) report("extra_display", "the browser reports an extended desktop");
    const onOffline = () => goOffline();
    window.addEventListener("offline", onOffline);
    return () => {
      clearInterval(beat);
      clearInterval(clock);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", away);
      window.removeEventListener("focus", back);
      window.removeEventListener("offline", onOffline);
      clearInterval(typedTimer);
      flushTyped();
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCopy);
      document.removeEventListener("paste", onPaste);
    };
  }, [finish, goOffline]);

  // --- controls ---
  const toggleMute = () => {
    const next = !muted;
    live.current.muted = next;
    setMuted(next);
    session.stream.getAudioTracks().forEach((t) => (t.enabled = !next));
    // Stopping the recogniser drops the words not yet sent, so they leave the screen too.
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
    } catch {
      /* the server closes the interview on its own after two minutes offline */
    }
    finish("candidate_ended");
  };

  const rounds = pub?.rounds ?? [];
  const roundIndex = pub?.roundIndex ?? 0;
  const total = pub?.totalMs ?? config.lengthMinutes * 60_000;
  const partCount = rounds.length || config.roundCount;
  const partTitle = rounds[roundIndex]?.title;
  const view = roomView(moment, { muted, blocked: blocked !== null, soundOn });
  // The microphone alert is the one thing on screen when it shows, so a notice line waits behind it.
  const micAlert = moment.phase === "connecting" ? null : blocked;
  const speaking = moment.phase === "speaking";
  const keepGoing = () => {
    setConfirmEnd(false);
    requestAnimationFrame(() => endButton.current?.focus());
  };

  return (
    <div className="flex min-h-dvh flex-col bg-room text-room-ink">
      {offline && (
        // Covers the whole room; everything behind it is inert until the connection is back.
        <div className="fixed inset-0 z-40 grid place-items-center bg-room/95 p-6 text-center" role="alert" tabIndex={-1} ref={overlayRef}>
          <div>
            <div className="mx-auto size-8 animate-spin rounded-full border-2 border-room-edge border-t-room-ink motion-reduce:animate-none" aria-hidden />
            <p className="text-title3 mt-4">Reconnecting…</p>
            <p className="text-caption mt-1 max-w-sm text-room-ink-2">{W.PAUSED}</p>
          </div>
        </div>
      )}
      {/* Top, small: the agency, recording, the clock; then how far along (Part N of M), drawn once more as a segment bar. */}
      <header inert={offline} className="px-4 pt-3 sm:px-6 [@media(max-height:420px)]:pt-1">
        <div className="mx-auto flex max-w-6xl items-center gap-3">
          <div className="min-w-0 flex-1">{brand}</div>
          {recording && (
            <p className="text-caption flex shrink-0 items-center gap-2 rounded-pill bg-room-quiet px-3 py-1 font-medium">
              <span aria-hidden className="size-2 rounded-full bg-room-rec motion-safe:animate-pulse" />
              {W.RECORDING_ON}
            </p>
          )}
          <span className="num text-caption shrink-0 rounded-pill bg-room-quiet px-3 py-1 whitespace-nowrap text-room-ink-2">
            <span className="sr-only">Time used: </span>
            <span className="text-room-ink">{formatClock(elapsed)}</span> <span aria-hidden>/</span>
            <span className="sr-only"> of </span> {formatClock(total)}
          </span>
        </div>
        <div className="mx-auto mt-2 flex max-w-6xl items-center gap-3 [@media(max-height:420px)]:mt-1">
          <p className="text-caption min-w-0 truncate text-room-ink-2">
            Part {roundIndex + 1} of {partCount}
            {partTitle ? <span className="hidden sm:inline">: {partTitle}</span> : null}
          </p>
          <ol className="flex min-w-24 flex-1 items-center gap-1" aria-label="Interview parts">
            {(rounds.length ? rounds : Array.from({ length: config.roundCount }, () => ({ title: "" }))).map((r, i) => (
              <li key={i} className="min-w-0 flex-1" aria-current={i === roundIndex ? "step" : undefined}>
                <span className="sr-only">
                  Part {i + 1}
                  {r.title ? `: ${r.title}` : ""}, {i < roundIndex ? "done" : i === roundIndex ? "current" : "not yet"}
                </span>
                <div aria-hidden className={`h-1 rounded-full ${i < roundIndex ? "bg-room-ink-2" : i === roundIndex ? "bg-accent-on-dark" : "bg-room-quiet"}`} />
              </li>
            ))}
          </ol>
        </div>
        {demo && <p className="text-caption mx-auto mt-1 max-w-6xl text-room-warn [@media(max-height:420px)]:hidden">Demonstration, scripted interviewer</p>}
      </header>

      <main className="flex min-h-0 flex-1 flex-col" inert={offline}>
        <h1 ref={headingRef} tabIndex={-1} className="sr-only">Interview with Anna, the AI interviewer, for {config.jobTitle}</h1>
        {/* The interviewer is the one focal point; the candidate is the small tile in its corner. The tile contract is unchanged:
            tileRef fills a relative, overflow-hidden, min-h-0 box. */}
        <div className="flex min-h-48 flex-1 px-3 pt-3 sm:px-6 sm:pt-4 [@media(max-height:420px)]:min-h-32 [@media(max-height:420px)]:pt-1">
          <section aria-label="Interviewer video" className={`relative mx-auto min-h-0 w-full max-w-6xl flex-1 overflow-hidden rounded-card bg-room-tile ring-2 transition-shadow duration-200 ease-out ${speaking ? "ring-accent-on-dark" : "ring-transparent"}`}>
            <div ref={tileRef} className="absolute inset-0" />
            <div className="text-caption absolute bottom-3 left-3 flex items-center gap-2 rounded-pill bg-room/80 px-3 py-1 font-medium">
              <span className={`size-2 rounded-full ${speaking ? "bg-accent-on-dark" : "bg-room-edge"}`} aria-hidden />
              Anna · AI interviewer
            </div>
            {/* Lit while it is the candidate's turn and the microphone is open, as the interviewer's ring is while she speaks. */}
            <div className={`absolute right-3 bottom-3 aspect-[3/4] w-24 overflow-hidden rounded-control bg-room-quiet ring-2 transition-shadow duration-200 ease-out sm:aspect-video sm:w-44 lg:w-56 ${view.meter ? "ring-room-ink/80" : "ring-room/70"}`}>
              <SelfView stream={session.stream} cameraOn={cameraOn && hasCamera} name={config.firstName} muted={muted} />
            </div>
          </section>
        </div>

        {/* Whose turn it is, then only the words of this turn: Anna's while she speaks, yours while you answer, nothing while she thinks. */}
        <section aria-label="Live captions" className="px-4 pt-4 sm:px-6 [@media(max-height:420px)]:pt-1">
          <div className="mx-auto flex max-w-3xl flex-col items-center">
            <StatusPill status={view.status}>{view.meter && <MicMeter stream={session.stream} audioContext={session.audioContext} />}</StatusPill>
            <Captions view={view} lang={config.language} />
            {/* Screen readers get each complete reply once, not every caption update. */}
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

        {micAlert && (
          <div role="alert" className="mx-auto mt-3 w-full max-w-3xl px-4 sm:px-6">
            <div className="flex gap-3 rounded-card bg-room-warn/10 px-4 py-3 text-room-warn ring-1 ring-room-warn/40">
              <RoomIcon name="alert" />
              <div>
                <p className="text-callout">{BLOCKED[micAlert].title}</p>
                <p className="mt-1">This interview is answered by voice only. {BLOCKED[micAlert].fix} If that does not work, contact {config.privacyContact ?? `the recruiter at ${config.agencyName}`} to ask for a different way to take part.</p>
                <button type="button" className="ui-btn mt-3 contrast-more:border-room-edge" onClick={() => window.location.reload()}>
                  Reload and try again
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* The call controls, centred: your microphone, camera and sound, then End, set apart and red. */}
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
          {/* Centred on the round faces: 32px tall, 8px down a 48px face, 12px down a 56px one. */}
          <span aria-hidden className="mx-1 mt-2 h-8 w-px bg-room-quiet sm:mx-2 sm:mt-3" />
          <EndControl open={confirmEnd} onClick={() => (confirmEnd ? keepGoing() : setConfirmEnd(true))} buttonRef={endButton} />
        </div>
      </footer>
    </div>
  );
}
