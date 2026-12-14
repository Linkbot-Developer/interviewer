import { rms } from "./audio";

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
};

export interface SttEngine {
  readonly kind: "browser" | "server";
  /** Begin listening for one answer. */
  start(): void;
  /** Stop listening and discard anything not yet reported. */
  stop(): void;
  /** Report what has been heard so far right now, without waiting for a pause. */
  commit(): void;
  destroy(): void;
}

// How long a pause must last before the answer is offered for sending. The room
// then shows a countdown the candidate can cancel, so a thinking pause is safe.
const END_OF_SPEECH_MS = 3000;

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
export const serverSttAvailable = () => typeof window !== "undefined" && typeof MediaRecorder !== "undefined";

export class WebSpeechStt implements SttEngine {
  readonly kind = "browser" as const;
  private rec: Recognition | null = null;
  private active = false;
  private finalText = "";
  private interim = "";
  private startedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private lang: string, private handlers: SttHandlers) {}

  start() {
    const Ctor = recognitionCtor();
    if (!Ctor) return this.handlers.onError("Speech recognition is not available in this browser.");
    this.stop();
    this.active = true;
    this.finalText = "";
    this.interim = "";
    this.startedAt = 0;
    this.open(Ctor);
  }

  private open(Ctor: new () => Recognition) {
    const rec = new Ctor();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      if (!this.active) return;
      if (!this.startedAt) {
        this.startedAt = Date.now();
        this.handlers.onSpeechStart?.();
      }
      this.interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        if (r.isFinal) this.finalText = `${this.finalText} ${r[0].transcript}`.trim();
        else this.interim += r[0].transcript;
      }
      this.handlers.onInterim(`${this.finalText} ${this.interim}`.trim());
      this.armTimer();
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        this.active = false;
        this.handlers.onError("Microphone access was blocked. You can type your answers instead.");
      } else if (e.error === "network") {
        this.active = false;
        this.handlers.onError("Speech recognition lost its connection. You can type your answers instead.");
      }
      // "no-speech" and "aborted" are routine; onend restarts the recogniser.
    };
    rec.onend = () => {
      if (this.active && this.rec === rec) this.open(Ctor); // browsers end sessions after a while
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
    this.timer = setTimeout(() => this.commit(), END_OF_SPEECH_MS);
  }

  commit() {
    const text = `${this.finalText} ${this.interim}`.trim();
    if (!this.active || !text) return;
    const duration = this.startedAt ? Date.now() - this.startedAt : 0;
    this.stop();
    this.handlers.onFinal(text, duration);
  }

  stop() {
    this.active = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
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
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private analyser: AnalyserNode;
  private scratch: Uint8Array<ArrayBuffer>;
  private source: MediaStreamAudioSourceNode;
  private poll: ReturnType<typeof setInterval> | null = null;
  private speechAt = 0;
  private lastLoudAt = 0;
  private active = false;

  constructor(private stream: MediaStream, ctx: AudioContext, private handlers: SttHandlers) {
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.scratch = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
    this.source = ctx.createMediaStreamSource(stream);
    this.source.connect(this.analyser);
  }

  start() {
    this.stop();
    this.active = true;
    this.chunks = [];
    this.speechAt = 0;
    // Audio tracks only. The stream also carries the camera for the self-view,
    // and video must never leave the candidate's device.
    const recorder = new MediaRecorder(new MediaStream(this.stream.getAudioTracks()));
    recorder.ondataavailable = (e) => e.data.size > 0 && this.chunks.push(e.data);
    this.recorder = recorder;
    recorder.start(500);
    this.poll = setInterval(() => {
      const now = Date.now();
      if (rms(this.analyser, this.scratch) > 0.035) {
        if (!this.speechAt) {
          this.speechAt = now;
          this.handlers.onSpeechStart?.();
          this.handlers.onInterim("…");
        }
        this.lastLoudAt = now;
      } else if (this.speechAt && now - this.lastLoudAt > END_OF_SPEECH_MS) {
        this.commit();
      }
    }, 100);
  }

  commit() {
    const recorder = this.recorder;
    if (!this.active || !recorder || !this.speechAt) return;
    const duration = Date.now() - this.speechAt;
    this.active = false;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    recorder.onstop = async () => {
      const blob = new Blob(this.chunks, { type: recorder.mimeType || "audio/webm" });
      this.chunks = [];
      try {
        const res = await fetch("/api/stt", { method: "POST", headers: { "Content-Type": blob.type }, body: blob });
        const data = (await res.json()) as { text?: string; receipt?: string | null };
        // The text is passed on exactly as received: the receipt only matches that text.
        if (res.ok && data.text?.trim()) this.handlers.onFinal(data.text, duration, data.receipt ?? undefined);
        else this.handlers.onError("That answer could not be transcribed. Please repeat it or type it.");
      } catch {
        this.handlers.onError("That answer could not be transcribed. Please repeat it or type it.");
      }
    };
    recorder.stop();
    this.recorder = null;
  }

  stop() {
    this.active = false;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    const recorder = this.recorder;
    this.recorder = null;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.stop();
    }
    this.chunks = [];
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
