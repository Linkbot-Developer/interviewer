// The whole interview as one MP4 under rec/<candidateId>/interview-<digest>.mp4, joined from the processed pieces in
// playlist order, so a time in the file is the same time in the review page's player.

import { mkdtemp, rm, stat, statfs, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, desc, eq, exists, gte, inArray, isNull, notExists } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, recordingPieces, type PiecePlaylist } from "@/lib/db/schema";
import { logError, logInfo } from "@/lib/log";
import { flushDeletions, queueDeletion } from "./erase";
import { ffmpeg, ffmpegPath } from "./ffmpeg";
import { servePieces, type ServedPieces } from "./serve-pieces";
import { getStore, type RecordingStore } from "./store";
import { candidatePrefix, isWholeFilePath, wholeFilePath } from "./store-paths";
import { placePieces } from "./timeline";

type WholePiece = { id: string; path: string; bytes: number; hasVideo: boolean; durationMs: number; playlist: PiecePlaylist };

type Plan = {
  key: string;
  pieces: WholePiece[];
  /** The interview has ended and no piece is still on its way or being processed. */
  settled: boolean;
};

/** What the whole file should hold now, or null when there is nothing to make (nothing ready, erased, never recorded). */
async function plan(db: Db, candidateId: string): Promise<Plan | null> {
  const [c] = await db.select({ deletedAt: candidates.deletedAt, status: candidates.status, recording: candidates.recording }).from(candidates).where(eq(candidates.id, candidateId));
  if (!c || c.deletedAt || c.recording !== "on") return null;
  const rows = await db.select().from(recordingPieces).where(eq(recordingPieces.candidateId, candidateId));
  const ready = rows.filter((r) => r.state === "ready" && r.path && r.playlist && r.durationMs);
  if (ready.length === 0) return null;
  const byId = new Map(ready.map((r) => [r.id, r]));
  const pieces = placePieces(ready).placed.map(({ id }) => {
    const r = byId.get(id)!;
    return { id, path: r.path!, bytes: r.bytes ?? 0, hasVideo: r.hasVideo, durationMs: r.durationMs!, playlist: r.playlist! };
  });
  const settled = c.status === "completed" && !rows.some((r) => r.state === "open" || r.state === "uploaded");
  return { key: wholeFilePath(candidateId, ready.map((r) => r.id)), pieces, settled };
}

type WholeState =
  /** Stored by this call. */
  | "saved"
  /** Already stored for the current pieces. */
  | "current"
  /** The interview is still running or a piece is on its way: made later (pass `force` to make it from what is ready). */
  | "waiting"
  /** Nothing to make: no piece is ready, the candidate was erased, the interview is not recorded, or no store or ffmpeg here. */
  | "none"
  /** Larger than this server can join in one go (temporary disk). The pieces still play on the review page. */
  | "too_large";

/**
 * Makes and stores the whole-interview MP4 if it is due and not stored yet, then deletes every other whole file of the
 * candidate. Safe to call any number of times, from any number of processes. `force` makes it from the pieces ready now,
 * even before the interview has settled.
 */
export async function saveWhole(db: Db, candidateId: string, opts: { force?: boolean; timeoutMs?: number } = {}): Promise<{ state: WholeState; key: string | null }> {
  const store = getStore();
  if (!store || !ffmpegPath()) return { state: "none", key: null };
  let state: WholeState = "current";
  for (let round = 0; round < 2; round++) {
    const want = await plan(db, candidateId);
    if (!want) return { state: "none", key: null };
    if (!want.settled && !opts.force) return { state: "waiting", key: want.key };
    if (!(await store.head(want.key))) {
      const made = await make(store, want, opts.timeoutMs ?? 240_000);
      if (made === "too_large") return { state: "too_large", key: null };
      state = "saved";
    }
    const stored = await store.list(candidatePrefix(candidateId));
    const now = await plan(db, candidateId);
    const stale = stored.filter((p) => isWholeFilePath(p) && p !== now?.key);
    if (stale.length) {
      await queueDeletion(db, stale);
      await flushDeletions(db).catch((error) => logError("recording.flush", error));
    }
    if (!now) return { state: "none", key: null };
    if (now.key === want.key) return { state, key: want.key };
  }
  return { state: "waiting", key: null };
}

/** Whether the joined file, about the pieces' size plus a margin, fits on the temporary disk under `dir`. */
async function fitsOnDisk(dir: string, pieces: WholePiece[]): Promise<boolean> {
  const need = pieces.reduce((s, p) => s + p.bytes, 0) * 1.2;
  const fs = await statfs(dir);
  const free = fs.bavail * fs.bsize;
  if (need <= free) return true;
  logInfo("recording.whole", "too large to join here", { mb: Math.round(need / 1e6), freeMb: Math.round(free / 1e6) });
  return false;
}

/** Joins the pieces into one MP4 in a temporary folder and stores it under `want.key`. */
async function make(store: RecordingStore, want: Plan, timeoutMs: number): Promise<"saved" | "too_large"> {
  const dir = await mkdtemp(path.join(tmpdir(), "recwhole-"));
  let served: ServedPieces | null = null;
  try {
    if (!(await fitsOnDisk(dir, want.pieces))) return "too_large";
    const started = Date.now();
    const { url } = (served = await servePieces(store, want.pieces));
    const out = path.join(dir, "interview.mp4");
    const shapes = await Promise.all(want.pieces.map((p) => shapeOf(store, p)));
    const copy = shapes.every((s) => s.video === shapes[0]!.video && s.audio === shapes[0]!.audio);
    if (copy) {
      const list = path.join(dir, "list.ffconcat");
      await writeFile(list, ["ffconcat version 1.0", ...want.pieces.map((_, i) => `file '${url(i)}'`), ""].join("\n"));
      await ffmpeg(["-protocol_whitelist", "file,http,tcp", "-f", "concat", "-safe", "0", "-i", list, "-map", "0", "-c", "copy", "-movflags", "+faststart", "-f", "mp4", out], timeoutMs);
    } else {
      await ffmpeg(convertArgs(want.pieces, shapes, url, out), timeoutMs);
    }
    await store.write(want.key, out, "video/mp4");
    logInfo("recording.whole", "interview file stored", { pieces: want.pieces.length, mb: Math.round((await stat(out)).size / 1e6), copied: copy, seconds: Math.round((Date.now() - started) / 1000) });
    return "saved";
  } finally {
    await served?.close();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

type Shape = { video: string | null; audio: string | null };

/**
 * A piece's codec setup, read from its init section: the H.264 decoder configuration (the avcC box) and the AAC entry's
 * channel count, sample size and sample rate (bytes 20 to 32 after "mp4a"). A stream in another codec gets a value unique
 * to the piece. Null: the piece has no such stream.
 */
async function shapeOf(store: RecordingStore, piece: WholePiece): Promise<Shape> {
  const [len, start] = piece.playlist.map.split("@").map(Number) as [number, number];
  const file = await store.read(piece.path, `bytes=${start}-${start + len - 1}`);
  if (!file) throw new Error("recording piece missing from the store");
  const init = Buffer.from(await new Response(file.body).arrayBuffer());
  const at = (fourcc: string) => init.indexOf(fourcc, 4, "latin1");
  const stream = (entry: string, handler: string, bytes: (i: number) => Buffer) => {
    const i = at(entry);
    if (i >= 4) return bytes(i).toString("hex");
    return at(handler) >= 4 ? `other-${piece.id}` : null;
  };
  return {
    video: stream("avcC", "vide", (i) => init.subarray(i + 4, i - 4 + init.readUInt32BE(i - 4))),
    audio: stream("mp4a", "soun", (i) => init.subarray(i + 20, i + 32)),
  };
}

const SIZE = { w: 640, h: 360 };

/** Converts every piece to 640x360 H.264 at 30 fps and 48 kHz stereo AAC, then joins them: for pieces that differ. */
function convertArgs(pieces: WholePiece[], shapes: Shape[], url: (i: number) => string, out: string): string[] {
  const withVideo = shapes.some((s) => s.video);
  const args = ["-protocol_whitelist", "file,http,tcp"];
  pieces.forEach((_, i) => args.push("-i", url(i)));
  const chains: string[] = [];
  const pads: string[] = [];
  pieces.forEach((p, i) => {
    const seconds = (p.durationMs / 1000).toFixed(3);
    if (withVideo) {
      chains.push(
        shapes[i]!.video
          ? `[${i}:v:0]setpts=PTS-STARTPTS,scale=${SIZE.w}:${SIZE.h}:force_original_aspect_ratio=decrease,pad=${SIZE.w}:${SIZE.h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v${i}]`
          : `color=c=black:s=${SIZE.w}x${SIZE.h}:r=30:d=${seconds},format=yuv420p[v${i}]`,
      );
      pads.push(`[v${i}]`);
    }
    chains.push(shapes[i]!.audio ? `[${i}:a:0]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]` : `anullsrc=r=48000:cl=stereo,atrim=duration=${seconds}[a${i}]`);
    pads.push(`[a${i}]`);
  });
  const graph = `${chains.join(";")};${pads.join("")}concat=n=${pieces.length}:v=${withVideo ? 1 : 0}:a=1${withVideo ? "[v]" : ""}[a]`;
  args.push("-filter_complex", graph);
  if (withVideo) args.push("-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-maxrate", "700k", "-bufsize", "1400k", "-pix_fmt", "yuv420p");
  args.push("-map", "[a]", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "-f", "mp4", out);
  return args;
}

const LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * For the maintenance job: makes the whole file of interviews that ended in the last three days and still lack it.
 * Checks at most 20, makes at most `limit`.
 */
export async function saveDueWholes(db: Db, opts: { now?: Date; limit?: number } = {}): Promise<number> {
  if (!getStore() || !ffmpegPath()) return 0;
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 2;
  const piecesIn = (states: ("ready" | "open" | "uploaded")[]) =>
    db.select({ id: recordingPieces.id }).from(recordingPieces).where(and(eq(recordingPieces.candidateId, candidates.id), inArray(recordingPieces.state, states)));
  const due = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.recording, "on"),
        eq(candidates.status, "completed"),
        isNull(candidates.deletedAt),
        gte(candidates.completedAt, new Date(now.getTime() - LOOKBACK_MS)),
        exists(piecesIn(["ready"])),
        notExists(piecesIn(["open", "uploaded"])),
      ),
    )
    .orderBy(desc(candidates.completedAt))
    .limit(20);
  let saved = 0;
  for (const { id } of due) {
    if (saved >= limit) break;
    try {
      if ((await saveWhole(db, id)).state === "saved") saved += 1;
    } catch (error) {
      logError("recording.whole", error);
    }
  }
  return saved;
}
