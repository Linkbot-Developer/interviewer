// The candidate's browser side of interview recording. Client only.
//
// What is recorded: the camera, and one sound track mixed in an AudioContext from the candidate's microphone and the
// interviewer's voice. The interviewer's voice is the server speech the room already fetched for each sentence, played
// into the mix at the moment the avatar starts it; nothing is taken from the speakers, and the hosted avatar's WebRTC
// track is never used (it records silent in Safari). A sentence that could not go into the mix is reported with the
// piece, and the server recreates it.
//
// The recording is cut into pieces of PIECE_MS. Each is uploaded as soon as it ends (a crash, a reload or a lost connection
// loses at most one piece), kept in IndexedDB until the server has it, and retried with backoff.

import type { SentenceAuth } from "@/lib/voice/speaker";
import { FINAL_UPLOAD_WAIT_MS, PIECE_MS, TIMESLICE_MS, VIDEO_BPS, audioBitsFor, baseType, pickRecordingType } from "./config";

type Unmixed = SentenceAuth & { text: string; offsetMs: number };
type PieceMeta = { pieceId: string; upload: "r2" | "disk"; path: string };
type Finished = PieceMeta & { mime: string; blob: Blob; unmixed: Unmixed[]; endedAt: number; tries: number };

export type RecorderStatus = { state: "off" | "recording" | "saving" | "saved" | "unsaved"; pending: number };

// --- status, for the room's indicator and the closing page ---
let status: RecorderStatus = { state: "off", pending: 0 };
const listeners = new Set<() => void>();
const setStatus = (next: Partial<RecorderStatus>) => {
  status = { ...status, ...next };
  listeners.forEach((l) => l());
};
export const recorderStatus = {
  get: () => status,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

// --- IndexedDB: finished pieces wait here until the server confirms them ---
const DB_NAME = "interview-recording";
const openDb = () =>
  new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("pieces", { keyPath: "pieceId" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
async function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = run(db.transaction("pieces", mode).objectStore("pieces"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    } finally {
      db.close();
    }
  });
}
const saveLocal = (p: Finished) => idb("readwrite", (s) => s.put(p));
const dropLocal = (id: string) => idb("readwrite", (s) => s.delete(id));
const loadLocal = async () => ((await idb<Finished[]>("readonly", (s) => s.getAll() as IDBRequest<Finished[]>)) ?? []) as Finished[];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function postJson(url: string, body: unknown) {
  return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

/** Why this browser records nothing from now on. The server keeps it as a marker, so the review page says so. */
export type UnrecordedReason = "unsupported" | "no_type" | "start_failed";

function reportUnrecorded(reason: UnrecordedReason) {
  setStatus({ state: "unsaved" });
  void postJson("/api/interview/recording/unrecorded", { reason }).catch(() => {});
}

/** Registers the next piece with the server, which says where to upload it. Null when refused or unreachable. */
const register = (mime: string, hasVideo: boolean): Promise<PieceMeta | null> =>
  postJson("/api/interview/recording/piece", { mime, hasVideo })
    .then((r) => (r.ok ? (r.json() as Promise<PieceMeta>) : null))
    .catch(() => null);

/** One upload attempt: the file, then the completion. Throws to be retried; returns false when the server refuses for good. */
async function send(p: Finished): Promise<boolean> {
  const type = baseType(p.mime);
  if (p.upload === "r2") {
    // A fresh link each try: it is signed for this piece's path, type and exact size, and lasts ten minutes.
    const ask = await postJson("/api/interview/recording/upload", { pieceId: p.pieceId, size: p.blob.size });
    if (ask.status === 401 || ask.status === 403 || ask.status === 404 || ask.status === 400) return false;
    if (!ask.ok) throw new Error(`upload link ${ask.status}`);
    const { url, contentType } = (await ask.json()) as { url: string; contentType: string };
    const put = await fetch(url, { method: "PUT", headers: { "Content-Type": contentType }, body: p.blob });
    if (!put.ok) throw new Error(`upload ${put.status}`);
  } else {
    const res = await fetch(`/api/interview/recording/upload?piece=${encodeURIComponent(p.pieceId)}`, { method: "PUT", headers: { "Content-Type": type }, body: p.blob });
    if (res.status === 403 || res.status === 410 || res.status === 415 || res.status === 413) return false;
    if (!res.ok) throw new Error(`upload ${res.status}`);
  }
  const done = await postJson("/api/interview/recording/complete", {
    pieceId: p.pieceId,
    endedAgoMs: Math.max(0, Math.round(Date.now() - p.endedAt)),
    unmixed: p.unmixed.slice(0, 40).map(({ seq, n, sig, text, offsetMs }) => ({ seq, n, sig, text, offsetMs: Math.round(offsetMs) })),
  });
  if (done.ok) return true;
  if (done.status === 401 || done.status === 403 || done.status === 404 || done.status === 410 || done.status === 400) return false;
  throw new Error(`complete ${done.status}`);
}

// --- the upload queue: one at a time, in order ---
const queue: Finished[] = [];
let running: Promise<void> | null = null;
let gaveUp = 0;

function pump() {
  if (running) return running;
  running = (async () => {
    while (queue.length) {
      const p = queue[0]!;
      try {
        const ok = await send(p);
        if (!ok) gaveUp += 1;
        queue.shift();
        await dropLocal(p.pieceId);
      } catch {
        p.tries += 1;
        // The server stops taking uploads END_GRACE_MS after the end: past a dozen tries the piece is left for a later visit.
        if (p.tries >= 12) {
          queue.shift();
          gaveUp += 1;
        } else await sleep(Math.min(30_000, 1_000 * 2 ** p.tries));
      }
      setStatus({ pending: queue.length });
    }
    running = null;
  })();
  return running;
}

function enqueue(p: Finished) {
  queue.push(p);
  setStatus({ pending: queue.length });
  void saveLocal(p);
  void pump();
}

/** Pieces a previous page (a crash or reload) finished but never delivered. */
export async function resumeUploads() {
  const left = await loadLocal();
  for (const p of left) if (!queue.some((q) => q.pieceId === p.pieceId)) queue.push({ ...p, tries: 0 });
  if (queue.length) {
    setStatus({ pending: queue.length });
    void pump();
  }
}

/**
 * The interviewer's voice, as the recording hears it. `play` takes a copy of each sentence's server audio when the avatar
 * starts it; `missed` notes a sentence that has none, so the server recreates it; `interrupt` cuts it off with the avatar.
 */
export type VoiceTap = { play(audio: ArrayBuffer, auth: SentenceAuth & { text: string }): void; missed(auth: SentenceAuth & { text: string }): void; interrupt(): void };

export class InterviewRecorder implements VoiceTap {
  private dest: MediaStreamAudioDestinationNode;
  private output: MediaStream;
  private mime: string;
  private hasVideo: boolean;
  private current: {
    rec: MediaRecorder;
    chunks: Blob[];
    started: number;
    pieceId: Promise<PieceMeta | null>;
    unmixed: Unmixed[];
    closed?: Promise<void>;
  } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private voices = new Set<AudioBufferSourceNode>();
  private stopped = false;
  /** A recorder could not be started: nothing after that point is recorded. */
  private broken = false;

  private constructor(private ctx: AudioContext, stream: MediaStream, mime: string) {
    this.mime = mime;
    this.hasVideo = mime.startsWith("video/");
    this.dest = ctx.createMediaStreamDestination();
    if (stream.getAudioTracks().length) ctx.createMediaStreamSource(stream).connect(this.dest);
    this.output = new MediaStream([...(this.hasVideo ? stream.getVideoTracks().slice(0, 1) : []), ...this.dest.stream.getAudioTracks()]);
  }

  /**
   * Null when this browser cannot record at all. The room carries on without a recording indicator, and the server is told
   * why, so the review page says the recording failed instead of showing nothing.
   */
  static create(ctx: AudioContext | null, stream: MediaStream | null): InterviewRecorder | null {
    if (!ctx || !stream || typeof MediaRecorder === "undefined") {
      reportUnrecorded("unsupported");
      return null;
    }
    const withVideo = stream.getVideoTracks().length > 0;
    const mime = pickRecordingType((t) => MediaRecorder.isTypeSupported(t), withVideo) ?? (withVideo ? pickRecordingType((t) => MediaRecorder.isTypeSupported(t), false) : null);
    if (!mime) {
      reportUnrecorded("no_type");
      return null;
    }
    const r = new InterviewRecorder(ctx, stream, mime);
    // The browser listed the type but cannot record this stream (startPiece has told the server).
    if (!r.startPiece()) return null;
    void resumeUploads();
    setStatus({ state: "recording" });
    return r;
  }

  /** Starts the next piece. False when no recorder could be started; nothing more is recorded then, and the server is told. */
  private startPiece(): boolean {
    if (this.stopped) return false;
    // A suspended context (autoplay rules, a phone back from the background) feeds silence: both voices would be lost.
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(this.output, { mimeType: this.mime, videoBitsPerSecond: this.hasVideo ? VIDEO_BPS : undefined, audioBitsPerSecond: audioBitsFor(this.mime) });
      // The handlers below are set in this same task, before any event can be delivered.
      rec.start(TIMESLICE_MS);
    } catch {
      this.broken = true;
      reportUnrecorded("start_failed");
      return false;
    }
    const piece: NonNullable<InterviewRecorder["current"]> = { rec, chunks: [], started: Date.now(), unmixed: [], pieceId: register(this.mime, this.hasVideo) };
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) piece.chunks.push(e.data);
    };
    rec.onstop = () => {
      piece.closed = this.endPiece(piece);
    };
    this.current = piece;
    // Stop, then start a new recorder (never pause): every piece is a file that plays on its own.
    this.timer = setTimeout(() => this.rotate(), PIECE_MS);
    return true;
  }

  private rotate() {
    const piece = this.current;
    this.current = null;
    if (piece && piece.rec.state !== "inactive") piece.rec.stop();
    this.startPiece();
  }

  private async endPiece(piece: NonNullable<InterviewRecorder["current"]>) {
    const endedAt = Date.now();
    if (piece.chunks.length === 0) {
      // Nothing was recorded in it: the server drops the registration, so the recording does not wait for a piece that never comes.
      const meta = await piece.pieceId;
      if (meta) void postJson("/api/interview/recording/complete", { pieceId: meta.pieceId, empty: true }).catch(() => {});
      return;
    }
    // Registered when the piece started. If that request failed, once more now, rather than dropping the piece unseen.
    const meta = (await piece.pieceId) ?? (await register(this.mime, this.hasVideo));
    if (!meta) {
      gaveUp += 1;
      return;
    }
    enqueue({ ...meta, mime: this.mime, blob: new Blob(piece.chunks, { type: baseType(this.mime) }), unmixed: piece.unmixed, endedAt, tries: 0 });
  }

  play(audio: ArrayBuffer, auth: SentenceAuth & { text: string }) {
    if (this.stopped) return;
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
    const at = this.current;
    // decodeAudioData detaches the buffer it is given: this is a copy, the avatar keeps its own.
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

  missed(auth: SentenceAuth & { text: string }) {
    this.note(auth);
  }

  private note(auth: SentenceAuth & { text: string }) {
    const piece = this.current;
    if (!piece || piece.unmixed.length >= 40) return;
    piece.unmixed.push({ seq: auth.seq, n: auth.n, sig: auth.sig, text: auth.text, offsetMs: Date.now() - piece.started });
  }

  interrupt() {
    for (const v of this.voices) {
      try {
        v.stop();
      } catch {
        // already ended
      }
    }
    this.voices.clear();
  }

  /** The interview ended: the last piece is closed and uploaded. Resolves when everything is saved, or after a wait. */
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
    await Promise.race([(async () => {
      while (queue.length || running) await (running ?? sleep(50));
    })(), sleep(FINAL_UPLOAD_WAIT_MS)]);
    setStatus({ state: queue.length || gaveUp || this.broken ? "unsaved" : "saved" });
  }
}

/** While pieces wait for upload, leaving the page asks first. */
export function warnOnLeave(e: BeforeUnloadEvent) {
  if (status.pending > 0) {
    e.preventDefault();
    e.returnValue = "";
  }
}
