// Speech-to-text through /api/stt: records one utterance with a voice-activity detector, with no interim text.
import { micLevel } from "./audio";
import { startCapture, type Capture } from "./capture";
import { END_OF_SPEECH_MS, LOUD_RMS, type SttEngine, type SttHandlers } from "./stt";

export const serverSttAvailable = () => typeof window !== "undefined" && typeof AudioContext !== "undefined";

/** Loudness that counts as speech for a microphone with this noise floor, between 0.01 and LOUD_RMS. */
export function speechThreshold(noiseFloor: number): number {
  return Math.min(LOUD_RMS, Math.max(0.01, noiseFloor * 2.5 + 0.004));
}

const SAY_IT_AGAIN = "That answer could not be transcribed. Please say it again.";

export class ServerStt implements SttEngine {
  readonly kind = "server" as const;
  private capture: Capture | null = null;
  private level: () => number;
  private source: MediaStreamAudioSourceNode;
  private poll: ReturnType<typeof setInterval> | null = null;
  private speechAt = 0;
  private lastLoudAt = 0;
  private active = false;
  private noiseFloor = 0.01;

  constructor(private stream: MediaStream, private ctx: AudioContext, private handlers: SttHandlers, private pauseMs = END_OF_SPEECH_MS) {
    const mic = micLevel(ctx, stream, 1024);
    this.source = mic.source;
    this.level = mic.level;
  }

  start() {
    this.stop();
    this.active = true;
    this.speechAt = 0;
    if (this.ctx.state === "suspended") void this.ctx.resume();
    try {
      this.capture = startCapture(this.stream, this.ctx, this.source);
    } catch {
      this.active = false;
      this.fail("The microphone could not be read. Trying again.");
      return;
    }
    this.poll = setInterval(() => {
      const now = Date.now();
      const level = this.level();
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

  private stopPolling() {
    this.active = false;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
  }

  private commit() {
    const capture = this.capture;
    if (!this.active || !capture || !this.speechAt) return;
    const duration = Date.now() - this.speechAt;
    this.stopPolling();
    this.capture = null;
    void this.transcribe(capture, duration);
  }

  /** Sends the recorded answer to /api/stt and reports the text exactly as received, with its receipt. */
  private async transcribe(capture: Capture, duration: number) {
    try {
      const blob = await capture.stop();
      if (blob.size === 0) return this.fail(SAY_IT_AGAIN);
      const res = await fetch("/api/stt", { method: "POST", headers: { "Content-Type": blob.type || "audio/webm" }, body: blob });
      const data = (await res.json()) as { text?: string; receipt?: string | null; error?: string };
      if (res.ok && data.text?.trim()) this.handlers.onFinal(data.text, duration, data.receipt ?? undefined);
      else this.fail(res.status === 413 || res.status === 429 ? (data.error ?? SAY_IT_AGAIN) : SAY_IT_AGAIN);
    } catch {
      this.fail(SAY_IT_AGAIN);
    }
  }

  private fail(message: string) {
    (this.handlers.onRetry ?? this.handlers.onError)(message);
  }

  stop() {
    this.stopPolling();
    this.capture?.cancel();
    this.capture = null;
  }

  destroy() {
    this.stop();
    try {
      this.source.disconnect();
    } catch {}
  }
}
