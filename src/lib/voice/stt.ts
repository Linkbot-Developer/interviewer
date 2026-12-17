import { rms } from "./audio";
import { startCapture, type Capture } from "./capture";

// Speech-to-text engines for the meeting room.
//  - WebSpeechStt: the browser's streaming recogniser; gives interim captions.
//  - ServerStt: records one utterance with a simple voice-activity detector and
//    sends it to /api/stt. No interim text. Used where Web Speech is missing.
// Both report a finished utterance through onFinal after a pause in speech.

export type SttHandlers = {
  onInterim(text: string): void;
  /**
   * `receipt` comes only from ServerStt: the server's proof that it transcribed this exact text.
   * Send it with the answer (turn body field `receipt`) and the server stores the answer as voice;
   * without it the answer is stored as transcribed on the device. WebSpeechStt never has one.
   */
  onFinal(text: string, durationMs: number, receipt?: string): void;
  onSpeechStart?(): void;
  onError(message: string): void;
  /** A recording or transcription failed but the microphone is fine: show the message and listen again. */
  onRetry?(message: string): void;
};

export interface SttEngine {
  readonly kind: "browser" | "server";
  /** Begin listening for one answer. */
  start(): void;
  /** Stop listening and discard anything not yet reported. */
  stop(): void;
  destroy(): void;
}

/**
 * The silence that ends an answer. The room sends the answer as soon as it passes, with nothing to confirm, so it must
 * outlast a breath or a search for a word without keeping the candidate waiting for Anna's reply.
 */
export const END_OF_SPEECH_MS = 2500;
/** A candidate with extra time (timeFactor in percent, 100 for none) gets a proportionally longer pause. */
export const endOfSpeechMs = (timeFactor: number) => Math.round((END_OF_SPEECH_MS * timeFactor) / 100);

/** The words of a transcript, without the case and punctuation a recogniser revises after the fact. */
const wordsOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type RecognitionEvent = { resultIndex: number; results: { length: number; [i: number]: RecognitionResult } };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};

function recognitionCtor(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const browserSttAvailable = () => recognitionCtor() !== null;
// Any browser with Web Audio can record: capture.ts falls back to raw PCM where MediaRecorder is missing.
export const serverSttAvailable = () => typeof window !== "undefined" && typeof AudioContext !== "undefined";

/** Why the browser's recogniser cannot be relied on in this browser. */
export type Unusable = "denied" | "network" | "loop" | "deaf";

const QUICK_END_MS = 1500;
const QUICK_ENDS_BEFORE_GIVING_UP = 3;
const LOUD_WITHOUT_RESULT_MS = 6000;
export const LOUD_RMS = 0.035;

/**
 * Chromium forks without Google's speech service (Arc, Brave, Opera, Vivaldi, many embedded browsers) still
 * expose the Web Speech API, but it never returns a word: sometimes an error, sometimes it just ends again
 * at once, sometimes nothing at all. This spots those three cases so the room can switch engines.
 */
export class RecognitionHealth {
  private quickEnds = 0;
  private loudMs = 0;

  /** A result arrived: the recogniser works. */
  heard() {
    this.quickEnds = 0;
    this.loudMs = 0;
  }

  /** The recogniser ended after `livedMs` without a result. True when it keeps ending at once. */
  ended(livedMs: number): boolean {
    this.quickEnds = livedMs < QUICK_END_MS ? this.quickEnds + 1 : 0;
    return this.quickEnds >= QUICK_ENDS_BEFORE_GIVING_UP;
  }

  /** `dtMs` passed; the microphone was `loud` or not. True once speech-level sound has gone unheard for too long. */
  level(dtMs: number, loud: boolean): boolean {
    this.loudMs = loud ? this.loudMs + dtMs : Math.max(0, this.loudMs - dtMs / 2);
    return this.loudMs >= LOUD_WITHOUT_RESULT_MS;
  }
}

/** Loudness that counts as speech: a quiet microphone must still be heard, a noisy room must not trigger it. */
export function speechThreshold(noiseFloor: number): number {
  return Math.min(LOUD_RMS, Math.max(0.01, noiseFloor * 2.5 + 0.004));
}

export type WebSpeechOptions = {
  /** Current microphone loudness (0-1), to notice a recogniser that is deaf. */
  level?: () => number;
  /** When given, the recogniser reports being unusable here instead of showing an error, so another engine can take over. */
  onUnusable?: (why: Unusable) => void;
  /** The silence that ends an answer; see endOfSpeechMs. */
  pauseMs?: number;
};

export class WebSpeechStt implements SttEngine {
  readonly kind = "browser" as const;
  private rec: Recognition | null = null;
  private active = false;
  /** What earlier recogniser sessions heard during this answer: a new session's results start empty. */
  private carried = "";
  /** Everything heard during this answer. */
  private text = "";
  private startedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private health = new RecognitionHealth();
  private watch: ReturnType<typeof setInterval> | null = null;
  private openedAt = 0;

  constructor(private lang: string, private handlers: SttHandlers, private options: WebSpeechOptions = {}) {}

  /** Gives up on this recogniser. Without a stand-in engine the candidate is told, as before. */
  private giveUp(why: Unusable) {
    // Words already heard are reported, not dropped: an engine that takes over hears only what is said next.
    this.commit();
    this.stop();
    if (this.options.onUnusable) return this.options.onUnusable(why);
    if (why === "denied") this.handlers.onError("Microphone access was blocked.");
    else if (why === "network" || why === "loop") this.handlers.onError("Speech recognition lost its connection.");
  }

  start() {
    const Ctor = recognitionCtor();
    if (!Ctor) return this.handlers.onError("Speech recognition is not available in this browser.");
    this.stop();
    this.active = true;
    this.carried = "";
    this.text = "";
    this.startedAt = 0;
    this.health = new RecognitionHealth();
    this.open(Ctor);
    const level = this.options.level;
    if (level && this.options.onUnusable) {
      this.watch = setInterval(() => {
        if (this.active && this.health.level(250, level() > LOUD_RMS)) this.giveUp("deaf");
      }, 250);
    }
  }

  private open(Ctor: new () => Recognition) {
    const rec = new Ctor();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    this.openedAt = Date.now();
    rec.onresult = (e) => {
      if (!this.active || this.rec !== rec) return;
      this.health.heard();
      // The whole list is this session's transcript. Reading all of it, not from resultIndex on, means a browser that
      // sends earlier results again cannot repeat them.
      const session = Array.from({ length: e.results.length }, (_, i) => e.results[i]![0].transcript).join(" ");
      const text = `${this.carried} ${session}`.replace(/\s+/g, " ").trim();
      if (text === this.text) return;
      const spoke = wordsOf(text) !== wordsOf(this.text);
      this.text = text;
      this.handlers.onInterim(text);
      // A result that repeats the words already heard, or only punctuates them again, is not speech: it must not restart
      // the pause, or a recogniser that keeps reporting during a silence would never let the answer end.
      if (!spoke) return;
      if (!this.startedAt) {
        this.startedAt = Date.now();
        this.handlers.onSpeechStart?.();
      }
      this.armTimer();
    };
    rec.onerror = (e) => {
      if (this.rec !== rec || !this.active) return;
      if (e.error === "not-allowed" || e.error === "service-not-allowed") this.giveUp("denied");
      else if (e.error === "network" || e.error === "language-not-supported") this.giveUp("network");
      // "no-speech" and "aborted" are routine; onend restarts the recogniser.
    };
    rec.onend = () => {
      if (!this.active || this.rec !== rec) return;
      // Ending again and again at once, with nothing heard, is a recogniser that does not work here.
      if (this.health.ended(Date.now() - this.openedAt)) return this.giveUp("loop");
      this.carried = this.text;
      this.open(Ctor); // browsers end sessions after a while
    };
    this.rec = rec;
    try {
      rec.start();
    } catch {
      /* already started */
    }
  }

  private armTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.commit(), this.options.pauseMs ?? END_OF_SPEECH_MS);
  }

  /** Reports what has been heard and stops listening. With nothing heard it does nothing. */
  private commit() {
    const text = this.text;
    if (!this.active || !text) return;
    const duration = this.startedAt ? Date.now() - this.startedAt : 0;
    this.stop();
    this.handlers.onFinal(text, duration);
  }

  stop() {
    this.active = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
    const rec = this.rec;
    this.rec = null;
    try {
      rec?.abort();
    } catch {
      /* not running */
    }
  }

  destroy() {
    this.stop();
  }
}

export class ServerStt implements SttEngine {
  readonly kind = "server" as const;
  private capture: Capture | null = null;
  private analyser: AnalyserNode;
  private scratch: Uint8Array<ArrayBuffer>;
  private source: MediaStreamAudioSourceNode;
  private poll: ReturnType<typeof setInterval> | null = null;
  private speechAt = 0;
  private lastLoudAt = 0;
  private active = false;
  private noiseFloor = 0.01;

  constructor(private stream: MediaStream, private ctx: AudioContext, private handlers: SttHandlers, private pauseMs = END_OF_SPEECH_MS) {
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.scratch = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
    this.source = ctx.createMediaStreamSource(stream);
    this.source.connect(this.analyser);
  }

  start() {
    this.stop();
    this.active = true;
    this.speechAt = 0;
    // A browser may leave the audio context suspended until it is nudged; a suspended one reads silence.
    if (this.ctx.state === "suspended") void this.ctx.resume();
    // Audio only: the stream also carries the camera for the self-view, and video must never leave the device.
    try {
      this.capture = startCapture(this.stream, this.ctx, this.source);
    } catch {
      this.active = false;
      this.fail("The microphone could not be read. Trying again.");
      return;
    }
    this.poll = setInterval(() => {
      const now = Date.now();
      const level = rms(this.analyser, this.scratch);
      if (!this.speechAt) this.noiseFloor = this.noiseFloor * 0.95 + Math.min(level, 0.03) * 0.05;
      if (level > speechThreshold(this.noiseFloor)) {
        if (!this.speechAt) {
          this.speechAt = now;
          this.handlers.onSpeechStart?.();
          this.handlers.onInterim("…");
        }
        this.lastLoudAt = now;
      } else if (this.speechAt && now - this.lastLoudAt > this.pauseMs) {
        this.commit();
      }
    }, 100);
  }

  private commit() {
    const capture = this.capture;
    if (!this.active || !capture || !this.speechAt) return;
    const duration = Date.now() - this.speechAt;
    this.active = false;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    this.capture = null;
    const again = "That answer could not be transcribed. Please say it again.";
    void (async () => {
      try {
        const blob = await capture.stop();
        if (blob.size === 0) return this.fail(again);
        const res = await fetch("/api/stt", { method: "POST", headers: { "Content-Type": blob.type || "audio/webm" }, body: blob });
        const data = (await res.json()) as { text?: string; receipt?: string | null; error?: string };
        // The text is passed on exactly as received: the receipt only matches that text.
        if (res.ok && data.text?.trim()) this.handlers.onFinal(data.text, duration, data.receipt ?? undefined);
        else this.fail(res.status === 413 || res.status === 429 ? (data.error ?? again) : again);
      } catch {
        this.fail(again);
      }
    })();
  }

  /** Tell the room, and let it keep listening: a failed recording never moves a candidate off the microphone. */
  private fail(message: string) {
    (this.handlers.onRetry ?? this.handlers.onError)(message);
  }

  stop() {
    this.active = false;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    this.capture?.cancel();
    this.capture = null;
  }

  destroy() {
    this.stop();
    try {
      this.source.disconnect();
    } catch {
      /* already disconnected */
    }
  }
}

/**
 * Uses the browser's recogniser where it works and hands over to server transcription, for the rest of the
 * interview, the first time it proves unusable (Arc and other Chromium forks without Google's speech service).
 * With no server engine to fall back on, the recogniser's own error handling stays in charge.
 */
export class AdaptiveStt implements SttEngine {
  private current: SttEngine;
  private fellBack = false;
  private running = false;

  constructor(web: (onUnusable: ((why: Unusable) => void) | undefined) => SttEngine, private server: (() => SttEngine) | null) {
    this.current = web(server ? () => this.fallBack() : undefined);
  }

  get kind() {
    return this.current.kind;
  }

  start() {
    this.running = true;
    this.current.start();
  }

  stop() {
    this.running = false;
    this.current.stop();
  }

  destroy() {
    this.running = false;
    this.current.destroy();
  }

  private fallBack() {
    if (this.fellBack || !this.server) return;
    this.fellBack = true;
    this.current.destroy();
    this.current = this.server();
    if (this.running) this.current.start();
  }
}
