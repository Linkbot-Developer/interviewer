"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { mountAvatar, type AvatarProvider } from "@/lib/avatar";
import { Icon, type IconName } from "@/components/ui/icon";
import { formatClock } from "@/lib/format";
import type { PublicState } from "@/lib/interview/state";
import { SpeechQueue, createSentenceSplitter } from "@/lib/voice/speaker";
import { InterviewRecorder, warnOnLeave } from "@/lib/recording/recorder";
import { rms } from "@/lib/voice/audio";
import { AdaptiveStt, ServerStt, WebSpeechStt, browserSttAvailable, endOfSpeechMs, serverSttAvailable, type SttEngine } from "@/lib/voice/stt";
import { WithdrawButton } from "./flow";
import { shortcutLabel } from "./session-keys";
import { platformLine } from "./stage-map";
import type { CandidateConfig, JoinResult } from "./types";
import * as W from "./wording";

type Phase = "connecting" | "speaking" | "listening" | "thinking" | "ended";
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

  const [phase, setPhase] = useState<Phase>("connecting");
  const [caption, setCaption] = useState("");
  const [heard, setHeard] = useState("");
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
  // Complete interviewer replies, for screen readers. Visible captions update too often to announce.
  const [spoken, setSpoken] = useState("");

  const tileRef = useRef<HTMLDivElement>(null);
  const selfRef = useRef<HTMLVideoElement>(null);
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

  const go = useCallback((next: Phase) => {
    live.current.phase = next;
    setPhase(next);
    avatarRef.current?.setState(next === "connecting" || next === "ended" ? "idle" : next);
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
    go("ended");
    onEndedRef.current(reason);
  }, [go, session]);

  // The candidate cannot be heard: stop listening, and note no silence, until a reload brings the voice back.
  const block = useCallback((why: Blocked) => {
    live.current.blocked = true;
    setBlocked(why);
    sttRef.current?.stop();
    clearSilence();
  }, []);

  const listen = useCallback(() => {
    go("listening");
    setHeard("");
    clearSilence();
    if (live.current.blocked) return;
    // A candidate with extra time gets the same share more before a silence is noted.
    const silenceMs = (LONG_SILENCE_MS * config.timeFactor) / 100;
    silenceTimer.current = setTimeout(() => report("long_silence", `no answer for ${Math.round(silenceMs / 1000)}s after the question`), silenceMs);
    if (!live.current.muted) sttRef.current?.start();
  }, [go, config.timeFactor]);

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
    setHeard("");
    setNotice(null);
    go("thinking");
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
    setCaption("");
    go("speaking");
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
            // With sound on, captions follow the voice; with sound off they follow the text.
            if (!live.current.soundOn) setCaption(streamed);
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
    setSpoken(streamed);
    if (live.current.soundOn) await queue.drained();
    if (stale()) return;
    // With the sound off, from the start or turned off while Anna spoke, the caption is the whole reply, not the part that was spoken.
    if (!live.current.soundOn) setCaption(streamed);
    live.current.busy = false;
    if (live.current.ended || live.current.offline) return;
    if (end.state.done) {
      // Time to read or hear the goodbye before the screen changes.
      if (!live.current.soundOn) await sleep(8000);
      return finish("completed");
    }
    listen();
  }, [finish, go, goOffline, listen]);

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
      onSentenceStart: (text) => state.soundOn && setCaption((c) => (c && !c.endsWith(text) ? `${c} ${text}` : text)),
      record: () => recorderRef.current,
    });
    // Recorded interview: camera and both voices, from the moment the room opens.
    if (config.recorded && !recorderRef.current) {
      recorderRef.current = InterviewRecorder.create(session.audioContext, session.stream);
      setRecording(Boolean(recorderRef.current));
    }
    window.addEventListener("beforeunload", warnOnLeave);

    const handlers = {
      onInterim: (text: string) => setHeard(text),
      onSpeechStart: clearSilence,
      // The pause that ended the answer is the whole signal, as in a conversation: the answer goes to Anna at once.
      onFinal: (text: string, durationMs: number, receipt?: string) => void runTurn({ kind: "answer", text, durationMs, source: "voice", receipt }),
      // A failed recording or transcription keeps the candidate on the microphone: say so, then listen again.
      onRetry: (message: string) => {
        setNotice(message);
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
    if (selfRef.current) selfRef.current.srcObject = stream;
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
    if (next) sttRef.current?.stop();
    else if (live.current.phase === "listening" && !live.current.blocked) sttRef.current?.start();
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
  const status =
    phase === "connecting"
      ? "Connecting…"
      : phase === "thinking"
        ? "Anna is thinking…"
        : phase === "speaking"
          ? "Anna is speaking"
          : blocked
            ? "Anna cannot hear you."
            : muted
              ? "You are muted. Press Unmute to answer."
              : "Your turn. Anna is listening.";
  // The state is a word and an icon, never colour alone: connecting and thinking wait, speaking is the speaker, your turn is the mic.
  const stateIcon: IconName = phase === "connecting" || phase === "thinking" ? "clock" : phase === "speaking" ? "vol" : "mic";
  // The microphone alert is the one thing on screen when it shows, so a notice line waits behind it.
  const micAlert = phase === "connecting" ? null : blocked;
  const listening = phase === "listening" && !muted && !blocked;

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
      {/* One row: who is asking on the left, how far along on the right (Part N of M, then the clock). The segment bar is the same fact, drawn. */}
      <header inert={offline} className="px-4 pt-3 pb-2 sm:px-6 [@media(max-height:420px)]:py-1">
        <div className="flex items-center gap-x-4">
          <div className="min-w-0 flex-1">{brand}</div>
          {recording && (
            <p className="text-caption flex shrink-0 items-center gap-2 text-room-ink-2">
              <span aria-hidden className="size-2 rounded-full bg-room-warn" />
              {W.RECORDING_ON}
            </p>
          )}
          <p className="text-caption shrink-0 text-room-ink-2">
            Part {roundIndex + 1} of {partCount}
            {partTitle ? <span className="hidden sm:inline">: {partTitle}</span> : null}
          </p>
          <span className="num text-caption shrink-0 whitespace-nowrap text-room-ink-2">
            <span className="sr-only">Time used: </span>
            <span className="text-room-ink">{formatClock(elapsed)}</span> <span aria-hidden>/</span>
            <span className="sr-only"> of </span> {formatClock(total)}
          </span>
        </div>
        {demo && <p className="text-caption mt-1 text-room-warn [@media(max-height:420px)]:hidden">Demonstration, scripted interviewer</p>}
        <ol className="mt-2 flex items-center gap-1 [@media(max-height:420px)]:hidden" aria-label="Interview parts">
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
      </header>

      <main className="contents" inert={offline}>
      <h1 ref={headingRef} tabIndex={-1} className="sr-only">Interview with Anna, the AI interviewer, for {config.jobTitle}</h1>
      <div className="relative flex min-h-0 flex-1 flex-col gap-3 px-4 py-2 sm:px-6 lg:flex-row [@media(max-height:420px)]:py-0">
        {/* The one focal point: the interviewer. The tile contract is unchanged (tileRef, overflow-hidden, min-h-0); only its corners, ring and label changed. */}
        <section className={`relative min-h-0 flex-1 overflow-hidden rounded-card bg-room-tile ring-2 transition-shadow motion-reduce:transition-none ${phase === "speaking" ? "ring-accent-on-dark" : "ring-transparent"}`} aria-label="Interviewer video">
          <div ref={tileRef} className="absolute inset-0" />
          <div className="text-caption absolute bottom-2 left-2 flex items-center gap-2 rounded-control bg-room/80 px-2 py-1 font-medium">
            <span className={`size-2 rounded-full ${phase === "speaking" ? "bg-room-ink" : "bg-room-edge"}`} aria-hidden />
            Anna · AI interviewer
          </div>

          <div className="absolute top-2 right-2 aspect-video w-28 overflow-hidden rounded-control bg-room/70 ring-1 ring-room-edge sm:w-40 lg:hidden">
            <SelfView videoRef={null} stream={session.stream} cameraOn={cameraOn && hasCamera} name={config.firstName} muted={muted} listening={listening} compact />
          </div>
        </section>

        <aside className="hidden w-72 shrink-0 flex-col gap-3 lg:flex xl:w-80">
          <div className="relative aspect-video overflow-hidden rounded-card bg-room-tile">
            <SelfView videoRef={selfRef} stream={session.stream} cameraOn={cameraOn && hasCamera} name={config.firstName} muted={muted} listening={listening} />
          </div>
        </aside>

      </div>

      {/* Under the interviewer: one state line (icon and word), the question large, then at most one row of actions. */}
      <section className="px-4 sm:px-6" aria-label="Live captions">
        <div className="mx-auto max-w-4xl">
          <p className="text-callout flex items-center gap-2" role="status">
            <Icon name={stateIcon} size={20} />
            {status}
          </p>
          {/* The question is capped so the tile keeps at least ~160px: 80px under 700px tall (3 lines), 56px under 420px tall (2 lines); longer text scrolls inside. */}
          <p className="text-title3 ui-scroll-cue mt-2 max-h-32 min-h-12 overflow-y-auto font-medium [@media(max-height:700px)]:max-h-20 [@media(max-height:420px)]:mt-1 [@media(max-height:420px)]:min-h-0 [@media(max-height:420px)]:max-h-14" lang={config.language} tabIndex={0} role="group" aria-label="Caption text">
            {phase === "listening" && heard ? <><span className="text-room-ink-2" lang="en">You: </span>{heard}</> : caption ? <><span className="text-room-ink-2" lang="en">Anna: </span>{caption}</> : <span className="text-room-ink-2" lang="en">Captions appear here.</span>}
          </p>
          {/* Screen readers get each complete reply once, not every caption update. */}
          <p className="sr-only" aria-live="polite" lang={config.language}>{spoken}</p>
        </div>
        {notice && !micAlert && <p className="mx-auto mt-3 max-w-4xl rounded-control bg-room-warn/10 px-4 py-3 text-room-warn" role="status">{notice}</p>}
      </section>

      {micAlert && (
        <div role="alert" className="mx-auto mt-3 w-full max-w-4xl px-4 sm:px-6">
          <div className="rounded-card bg-room-warn/10 px-4 py-3 text-room-warn">
            <p className="text-callout">{BLOCKED[micAlert].title}</p>
            <p className="mt-1">This interview is answered by voice only. {BLOCKED[micAlert].fix} If that does not work, contact {config.privacyContact ?? `the recruiter at ${config.agencyName}`} to ask for a different way to take part.</p>
            <button type="button" className="ui-btn mt-3 contrast-more:border-room-edge" onClick={() => window.location.reload()}>Reload and try again</button>
          </div>
        </div>
      )}
      </main>

      {/* One calm row: the controls for your microphone, camera and sound, grouped on the left; End, quiet, on the right. */}
      <footer inert={offline} className="mt-3 flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6 [@media(max-height:420px)]:mt-1 [@media(max-height:420px)]:py-1">
        <div role="group" aria-label="Room controls" className="flex flex-wrap items-center gap-2">
          <RoomButton onClick={toggleMute} icon="mic" label={muted ? "Unmute" : "Mute"} />
          {hasCamera && <RoomButton onClick={toggleCamera} icon="cam" label={cameraOn ? "Turn camera off" : "Turn camera on"} />}
          <RoomButton onClick={toggleSound} icon="vol" label={soundOn ? "Turn sound off" : "Turn sound on"} />
        </div>
        {confirmEnd ? (
          <div className="flex w-full flex-col items-center gap-3 rounded-card bg-room-tile p-4" role="group" aria-label="End the interview" aria-describedby="end-consequence">
            <p id="end-consequence" className="max-w-prose text-center">{W.END_DIALOG}</p>
            <span className="flex flex-wrap items-center justify-center gap-2">
              <button type="button" className="ui-btn contrast-more:border-room-edge" autoFocus onClick={() => { setConfirmEnd(false); requestAnimationFrame(() => endButton.current?.focus()); }}>Keep going</button>
              <button type="button" className="ui-btn ui-btn-danger" onClick={endInterview}>End interview now</button>
            </span>
            <WithdrawButton dark stages={Boolean(config.stage)} token={config.token} platformLine={platformLine(config)} onDone={() => finish("withdrawn")} />
          </div>
        ) : (
          <button ref={endButton} type="button" className="ui-btn ui-btn-quiet ml-auto contrast-more:border-room-edge" onClick={() => setConfirmEnd(true)}>End</button>
        )}
      </footer>
    </div>
  );
}

// A toggle that says what pressing it does ("Mute" / "Unmute", "Turn camera off" / "Turn camera on"). The label changes inside this
// one button element, and there is no aria-pressed: a changing name plus a pressed state is read twice. Use one or the other.
function RoomButton({ onClick, label, icon }: { onClick: () => void; label: string; icon: IconName }) {
  return (
    <button type="button" onClick={onClick} className="ui-btn contrast-more:border-room-edge">
      <Icon name={icon} size={16} />
      {label}
    </button>
  );
}

function SelfView({ videoRef, stream, cameraOn, name, muted, listening, compact }: { videoRef: React.RefObject<HTMLVideoElement | null> | null; stream: MediaStream; cameraOn: boolean; name: string; muted: boolean; listening: boolean; compact?: boolean }) {
  const own = useRef<HTMLVideoElement>(null);
  const ref = videoRef ?? own;
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [ref, stream]);
  return (
    <>
      <video ref={ref} autoPlay playsInline muted className={`size-full -scale-x-100 object-cover ${cameraOn ? "" : "hidden"}`} />
      {!cameraOn && (
        <div className="absolute inset-0 grid place-items-center">
          <span className={`grid place-items-center rounded-full bg-room-quiet font-semibold ${compact ? "text-caption size-8" : "text-title3 size-16"}`}>{name.slice(0, 1).toUpperCase()}</span>
        </div>
      )}
      <div className="text-caption absolute bottom-1 left-1 flex items-center gap-1 rounded-control bg-room/80 px-2 py-1 font-medium">
        <span className={`size-2 rounded-full ${muted ? "bg-room-warn" : listening ? "bg-room-ink" : "bg-room-edge"}`} aria-hidden />
        You{muted ? " · muted" : ""}
      </div>
    </>
  );
}
