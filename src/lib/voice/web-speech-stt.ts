// Speech-to-text through the browser's streaming recogniser (Web Speech API), with interim captions.
import { END_OF_SPEECH_MS, LOUD_RMS, type SttEngine, type SttHandlers, type Unusable } from "./stt";

/** The words of a transcript, without case and punctuation. */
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

const QUICK_END_MS = 1500;
const QUICK_ENDS_BEFORE_GIVING_UP = 3;
const LOUD_WITHOUT_RESULT_MS = 6000;

/** Detects a recogniser that never returns words: one that keeps ending at once, or stays deaf to speech-level sound. */
export class RecognitionHealth {
  private quickEnds = 0;
  private loudMs = 0;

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

type WebSpeechOptions = {
  /** Current microphone loudness (0-1), to notice a recogniser that is deaf. */
  level?: () => number;
  /** When given, the recogniser reports being unusable here instead of showing an error. */
  onUnusable?: (why: Unusable) => void;
  pauseMs?: number;
};

export class WebSpeechStt implements SttEngine {
  readonly kind = "browser" as const;
  private rec: Recognition | null = null;
  private active = false;
  private earlierSessionsText = "";
  private text = "";
  private startedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private health = new RecognitionHealth();
  private watch: ReturnType<typeof setInterval> | null = null;
  private openedAt = 0;

  constructor(private lang: string, private handlers: SttHandlers, private options: WebSpeechOptions = {}) {}

  /** Reports what was heard, stops, then hands over to onUnusable or shows an error. */
  private giveUp(why: Unusable) {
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
    this.earlierSessionsText = "";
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
      const session = Array.from({ length: e.results.length }, (_, i) => e.results[i]![0].transcript).join(" ");
      const text = `${this.earlierSessionsText} ${session}`.replace(/\s+/g, " ").trim();
      if (text === this.text) return;
      const spoke = wordsOf(text) !== wordsOf(this.text);
      this.text = text;
      this.handlers.onInterim(text);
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
    };
    rec.onend = () => {
      if (!this.active || this.rec !== rec) return;
      if (this.health.ended(Date.now() - this.openedAt)) return this.giveUp("loop");
      this.earlierSessionsText = this.text;
      this.open(Ctor);
    };
    this.rec = rec;
    try {
      rec.start();
    } catch {}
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
    } catch {}
  }

  destroy() {
    this.stop();
  }
}
