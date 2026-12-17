// The candidate's browser side of interview recording: the camera and a mix of the microphone and the interviewer's
// voice, cut into pieces of PIECE_MS that are uploaded as each one ends. Client only.

import type { SentenceAuth } from "@/lib/voice/speaker";
import { FINAL_UPLOAD_WAIT_MS, MAX_UNMIXED, PIECE_MS, TIMESLICE_MS, VIDEO_BPS, audioBitsFor, baseType, pickRecordingType } from "./config";
import { setStatus } from "./recorder-status";
import { postJson } from "@/lib/post-json";
import { countUndelivered, enqueue, register, resumeUploads, settleUploads, type PieceMeta, type Unmixed } from "./uploads";

export { recorderStatus, warnOnLeave } from "./recorder-status";

type UnrecordedReason = "unsupported" | "no_type" | "start_failed";

type Piece = {
  rec: MediaRecorder;
  chunks: Blob[];
  started: number;
  meta: Promise<PieceMeta | null>;
  unmixed: Unmixed[];
  closed?: Promise<void>;
};

type Sentence = SentenceAuth & { text: string };

function reportUnrecorded(reason: UnrecordedReason) {
  setStatus({ state: "unsaved" });
  void postJson("/api/interview/recording/unrecorded", { reason }).catch(() => {});
}

/**
 * The interviewer's voice, as the recording hears it. `play` mixes in a sentence's server audio, `missed` notes a
 * sentence that has none so the server recreates it, and `interrupt` cuts the voice off.
 */
export type VoiceTap = { play(audio: ArrayBuffer, auth: Sentence): void; missed(auth: Sentence): void; interrupt(): void };

export class InterviewRecorder implements VoiceTap {
  private dest: MediaStreamAudioDestinationNode;
  private output: MediaStream;
  private mime: string;
  private hasVideo: boolean;
  private current: Piece | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private voices = new Set<AudioBufferSourceNode>();
  private stopped = false;
  private broken = false;

  private constructor(private ctx: AudioContext, stream: MediaStream, mime: string) {
    this.mime = mime;
    this.hasVideo = mime.startsWith("video/");
    this.dest = ctx.createMediaStreamDestination();
    if (stream.getAudioTracks().length) ctx.createMediaStreamSource(stream).connect(this.dest);
    this.output = new MediaStream([...(this.hasVideo ? stream.getVideoTracks().slice(0, 1) : []), ...this.dest.stream.getAudioTracks()]);
  }

  /** Starts recording. Null when this browser cannot record; the server is then told why. */
  static create(ctx: AudioContext | null, stream: MediaStream | null): InterviewRecorder | null {
    if (!ctx || !stream || typeof MediaRecorder === "undefined") {
      reportUnrecorded("unsupported");
      return null;
    }
    const supported = (type: string) => MediaRecorder.isTypeSupported(type);
    const withVideo = stream.getVideoTracks().length > 0;
    const mime = pickRecordingType(supported, withVideo) ?? (withVideo ? pickRecordingType(supported, false) : null);
    if (!mime) {
      reportUnrecorded("no_type");
      return null;
    }
    const r = new InterviewRecorder(ctx, stream, mime);
    if (!r.startPiece()) return null;
    void resumeUploads();
    setStatus({ state: "recording" });
    return r;
  }

  private resumeAudio() {
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
  }

  /** Starts the next piece. False when no recorder could be started, which stops the recording for good. */
  private startPiece(): boolean {
    if (this.stopped) return false;
    this.resumeAudio();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(this.output, { mimeType: this.mime, videoBitsPerSecond: this.hasVideo ? VIDEO_BPS : undefined, audioBitsPerSecond: audioBitsFor(this.mime) });
      rec.start(TIMESLICE_MS);
    } catch {
      this.broken = true;
      reportUnrecorded("start_failed");
      return false;
    }
    const piece: Piece = { rec, chunks: [], started: Date.now(), unmixed: [], meta: register(this.mime, this.hasVideo) };
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) piece.chunks.push(e.data);
    };
    rec.onstop = () => {
      piece.closed = this.endPiece(piece);
    };
    this.current = piece;
    this.timer = setTimeout(() => this.rotate(), PIECE_MS);
    return true;
  }

  private rotate() {
    const piece = this.current;
    this.current = null;
    if (piece && piece.rec.state !== "inactive") piece.rec.stop();
    this.startPiece();
  }

  private async endPiece(piece: Piece) {
    const endedAt = Date.now();
    if (piece.chunks.length === 0) {
      const meta = await piece.meta;
      if (meta) void postJson("/api/interview/recording/complete", { pieceId: meta.pieceId, empty: true }).catch(() => {});
      return;
    }
    const meta = (await piece.meta) ?? (await register(this.mime, this.hasVideo));
    if (!meta) {
      countUndelivered();
      return;
    }
    enqueue({ ...meta, mime: this.mime, blob: new Blob(piece.chunks, { type: baseType(this.mime) }), unmixed: piece.unmixed, endedAt, tries: 0 });
  }

  play(audio: ArrayBuffer, auth: Sentence) {
    if (this.stopped) return;
    this.resumeAudio();
    const at = this.current;
    this.ctx
      .decodeAudioData(audio.slice(0))
      .then((buffer) => {
        if (this.stopped) return;
        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(this.dest);
        src.onended = () => this.voices.delete(src);
        this.voices.add(src);
        src.start();
      })
      .catch(() => at && at === this.current && this.note(auth));
  }

  missed(auth: Sentence) {
    this.note(auth);
  }

  private note(auth: Sentence) {
    const piece = this.current;
    if (!piece || piece.unmixed.length >= MAX_UNMIXED) return;
    piece.unmixed.push({ seq: auth.seq, n: auth.n, sig: auth.sig, text: auth.text, offsetMs: Date.now() - piece.started });
  }

  interrupt() {
    for (const v of this.voices) {
      try {
        v.stop();
      } catch {}
    }
    this.voices.clear();
  }

  /** Closes the last piece and waits for every upload, at most FINAL_UPLOAD_WAIT_MS. */
  async finish(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.interrupt();
    const piece = this.current;
    this.current = null;
    if (piece && piece.rec.state !== "inactive") {
      const ended = new Promise<void>((resolve) => piece.rec.addEventListener("stop", () => resolve(), { once: true }));
      piece.rec.stop();
      await ended;
      await piece.closed;
    }
    setStatus({ state: "saving" });
    const delivered = await settleUploads(FINAL_UPLOAD_WAIT_MS);
    setStatus({ state: delivered && !this.broken ? "saved" : "unsaved" });
  }
}
