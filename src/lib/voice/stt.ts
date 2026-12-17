// Speech-to-text engine contract for the meeting room, and the engine that falls back from browser to server transcription.

export type SttHandlers = {
  onInterim(text: string): void;
  /**
   * `receipt` comes only from ServerStt: the server's proof that it transcribed this exact text. Send it with the answer
   * as the turn body's `receipt`.
   */
  onFinal(text: string, durationMs: number, receipt?: string): void;
  onSpeechStart?(): void;
  onError(message: string): void;
  /** A recording or transcription failed but the microphone works: show the message and keep listening. */
  onRetry?(message: string): void;
};

export interface SttEngine {
  readonly kind: "browser" | "server";
  start(): void;
  /** Stop listening and discard anything not yet reported. */
  stop(): void;
  destroy(): void;
}

/** The silence that ends an answer. */
export const END_OF_SPEECH_MS = 2500;
/** The end-of-answer silence scaled by timeFactor, a percentage where 100 means no extra time. */
export const endOfSpeechMs = (timeFactor: number) => Math.round((END_OF_SPEECH_MS * timeFactor) / 100);

export const LOUD_RMS = 0.035;

/** Why the browser's recogniser cannot be relied on in this browser. */
export type Unusable = "denied" | "network" | "loop" | "deaf";

/**
 * Uses the browser's recogniser until it reports itself unusable, then the server engine for the rest of the interview.
 * With no server engine, the recogniser handles its own errors.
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
