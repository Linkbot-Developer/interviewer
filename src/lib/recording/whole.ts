// The whole interview as one MP4 file: the candidate's camera, their voice and the interviewer's voice, H.264 and AAC with
// the index at the front (faststart), stored beside the pieces under rec/<candidateId>/interview-<digest>.mp4.
//
// Made once the interview has ended and every piece is processed, from the processed pieces in playlist order, so a time
// in the file is the same time in the review page's player. Gaps (a lost connection, a reload) are skipped in both.
//
// Idempotent without any record in the database: the file is named by the set of pieces it holds (wholeFilePath), and the
// store writes a file whole or not at all (R2: one PUT; disk: write beside, then rename). So "a file under the current name
// exists" means the work is done; a run that died left either nothing under that name or a complete file. Each run ends by
// deleting every other interview-*.mp4 of the candidate, and runs again if a piece became ready while it worked.
//
// Vercel limits: a Function has about 500 MB of /tmp, 2 GB of memory and 300 s. The pieces are never on disk: ffmpeg reads
// them through a loopback server that streams byte ranges from the store, so only the output is in /tmp, and the upload
// (R2Store.write) holds it in memory once. At the bitrate the browser is asked for (about 0.7 Mbit/s) that is about 80
// minutes of interview; a longer one is reported as too large and still plays, piece by piece, on the review page.

import { randomBytes } from "node:crypto";
import { mkdtemp, rm, stat, statfs, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { and, desc, eq, exists, gte, inArray, isNull, notExists } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, recordingPieces, settings, type PiecePlaylist } from "@/lib/db/schema";
import { logError, logInfo } from "@/lib/log";
import { flushDeletions, queueDeletion } from "./erase";
import { ffmpeg, ffmpegPath } from "./ffmpeg";
import { TTL_MARGIN_DAYS } from "./process";
import { candidatePrefix, getStore, isWholeFilePath, wholeFilePath, type RecordingStore } from "./store";
import { placePieces } from "./timeline";

type WholePiece = { id: string; path: string; bytes: number; hasVideo: boolean; durationMs: number; playlist: PiecePlaylist };

/** What the whole file should hold now, or null when there is nothing to make (nothing ready, erased, never recorded). */
type Plan = {
  key: string;
  pieces: WholePiece[];
  /** The interview has ended and no piece is still on its way or being processed: nothing will change the file any more. */
  settled: boolean;
};

async function plan(db: Db, candidateId: string): Promise<Plan | null> {
  const [c] = await db.select({ deletedAt: candidates.deletedAt, status: candidates.status, recording: candidates.recording }).from(candidates).where(eq(candidates.id, candidateId));
  if (!c || c.deletedAt || c.recording !== "on") return null;
  const rows = await db.select().from(recordingPieces).where(eq(recordingPieces.candidateId, candidateId));
  const ready = rows.filter((r) => r.state === "ready" && r.path && r.playlist && r.durationMs);
  if (ready.length === 0) return null;
  // The same order as the review page's playlist (by when each piece was recorded).
  const byId = new Map(ready.map((r) => [r.id, r]));
  const { placed } = placePieces(ready.map((r) => ({ id: r.id, startedAt: r.startedAt, durationMs: r.durationMs, hasVideo: r.hasVideo, filled: r.filled })));
  const pieces = placed.map(({ id }) => {
    const r = byId.get(id)!;
    return { id, path: r.path!, bytes: r.bytes ?? 0, hasVideo: r.hasVideo, durationMs: r.durationMs!, playlist: r.playlist! };
  });
  const settled = c.status === "completed" && !rows.some((r) => r.state === "open" || r.state === "uploaded");
  return { key: wholeFilePath(candidateId, ready.map((r) => r.id)), pieces, settled };
}

export type WholeState =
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
 * Makes and stores the whole-interview MP4 if it is due and not stored yet. Safe to call any number of times, from any
 * number of processes. `force` makes it from the pieces ready now even before the interview has settled (a download).
 */
export async function saveWhole(db: Db, candidateId: string, opts: { force?: boolean; timeoutMs?: number } = {}): Promise<{ state: WholeState; key: string | null }> {
  const store = getStore();
  if (!store || !ffmpegPath()) return { state: "none", key: null };
  let state: WholeState = "current";
  // A second round only when a piece became ready while the first one worked.
  for (let round = 0; round < 2; round++) {
    const want = await plan(db, candidateId);
    if (!want) return { state: "none", key: null };
    if (!want.settled && !opts.force) return { state: "waiting", key: want.key };
    if (!(await store.head(want.key))) {
      const made = await make(db, store, want, opts.timeoutMs ?? 240_000);
      if (made === "too_large") return { state: "too_large", key: null };
      state = "saved";
    }
    // Keep only the file for the pieces ready now; erased meanwhile, the new file goes too. Listed before the pieces are read
    // again: ready pieces only ever grow, so every file listed is for the current set or an older one, never a newer one
    // that another run is storing at this moment.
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

/** Joins the pieces into one MP4 in a temporary folder and stores it under `want.key`. */
async function make(db: Db, store: RecordingStore, want: Plan, timeoutMs: number): Promise<"saved" | "too_large"> {
  const dir = await mkdtemp(path.join(tmpdir(), "recwhole-"));
  let served: Awaited<ReturnType<typeof serve>> | null = null;
  try {
    // The output is about the pieces' size, copied or converted. It must fit on the temporary disk, with a margin.
    const need = want.pieces.reduce((s, p) => s + p.bytes, 0) * 1.2;
    const fs = await statfs(dir);
    if (need > fs.bavail * fs.bsize) {
      logInfo("recording.whole", "too large to join here", { mb: Math.round(need / 1e6), freeMb: Math.round((fs.bavail * fs.bsize) / 1e6) });
      return "too_large";
    }
    const started = Date.now();
    const { url } = (served = await serve(store, want.pieces));
    const out = path.join(dir, "interview.mp4");
    const shapes = await Promise.all(want.pieces.map((p) => shapeOf(store, p)));
    // Stream copy when every piece has exactly the same codec setup (the usual case: one browser, one recorder). Pieces from
    // different browsers or devices (a rejoin elsewhere, a piece without video) are converted to one setup instead.
    const copy = shapes.every((s) => s.video === shapes[0]!.video && s.audio === shapes[0]!.audio);
    if (copy) {
      const list = path.join(dir, "list.ffconcat");
      await writeFile(list, ["ffconcat version 1.0", ...want.pieces.map((_, i) => `file '${url(i)}'`), ""].join("\n"));
      await ffmpeg(["-protocol_whitelist", "file,http,tcp", "-f", "concat", "-safe", "0", "-i", list, "-map", "0", "-c", "copy", "-movflags", "+faststart", "-f", "mp4", out], timeoutMs);
    } else {
      await ffmpeg(convertArgs(want.pieces, shapes, url, out), timeoutMs);
    }
    const [cfg] = await db.select({ retentionDays: settings.retentionDays }).from(settings).where(eq(settings.id, 1));
    await store.write(want.key, out, "video/mp4", (cfg?.retentionDays ?? 30) + TTL_MARGIN_DAYS);
    logInfo("recording.whole", "interview file stored", { pieces: want.pieces.length, mb: Math.round((await stat(out)).size / 1e6), copied: copy, seconds: Math.round((Date.now() - started) / 1000) });
    return "saved";
  } finally {
    await served?.close();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Serves the pieces to ffmpeg on 127.0.0.1, for this run only, behind a random path. Range requests are passed to the
 * store, so ffmpeg reads each piece as it goes and nothing but the output is written to disk.
 */
async function serve(store: RecordingStore, pieces: WholePiece[]): Promise<{ url: (i: number) => string; close: () => Promise<void> }> {
  const token = randomBytes(12).toString("hex");
  const server: Server = createServer((req, res) => {
    const m = /^\/([0-9a-f]+)\/(\d+)\.mp4$/.exec(req.url ?? "");
    const piece = m && m[1] === token ? pieces[Number(m[2])] : undefined;
    if (!piece || (req.method !== "GET" && req.method !== "HEAD")) {
      res.writeHead(404).end();
      return;
    }
    store.read(piece.path, req.headers.range ?? null).then(
      (file) => {
        if (!file) return void res.writeHead(404).end();
        const headers: Record<string, string> = { "content-type": "video/mp4", "accept-ranges": "bytes" };
        if (file.contentLength != null) headers["content-length"] = String(file.contentLength);
        if (file.contentRange) headers["content-range"] = file.contentRange;
        res.writeHead(file.status, headers);
        if (req.method === "HEAD") return void file.body.cancel().then(() => res.end(), () => res.end());
        const body = Readable.fromWeb(file.body as never);
        // ffmpeg drops a connection when it seeks: stop reading from the store too.
        res.on("close", () => body.destroy());
        body.on("error", () => res.destroy());
        body.pipe(res);
      },
      () => res.writeHead(502).end(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: (i) => `http://127.0.0.1:${port}/${token}/${i}.mp4`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * A piece's codec setup, from its init section (a few hundred bytes read by range): the H.264 decoder configuration (avcC:
 * profile, level, size, SPS and PPS) and the AAC entry's channel count and sample rate. Two pieces may be joined by stream
 * copy only when both are byte for byte the same. Null: the piece has no such stream.
 */
async function shapeOf(store: RecordingStore, piece: WholePiece): Promise<{ video: string | null; audio: string | null }> {
  const [len, start] = piece.playlist.map.split("@").map(Number) as [number, number];
  const file = await store.read(piece.path, `bytes=${start}-${start + len - 1}`);
  if (!file) throw new Error("recording piece missing from the store");
  const init = Buffer.from(await new Response(file.body).arrayBuffer());
  const at = (fourcc: string) => init.indexOf(fourcc, 4, "latin1");
  const avcC = at("avcC");
  const mp4a = at("mp4a");
  // Processing makes every piece H.264 and AAC. Any other codec ("vide"/"soun" handler without these entries) is never copied.
  return {
    video: avcC >= 4 ? init.subarray(avcC + 4, avcC - 4 + init.readUInt32BE(avcC - 4)).toString("hex") : at("vide") >= 4 ? `other-${piece.id}` : null,
    // From the fourcc: 8 bytes of sample entry, 8 reserved, then channel count, sample size, 4 bytes, sample rate (16.16).
    audio: mp4a >= 4 ? init.subarray(mp4a + 20, mp4a + 32).toString("hex") : at("soun") >= 4 ? `other-${piece.id}` : null,
  };
}

/** The output size when pieces must be converted: the size the browser is asked to record (room.tsx). */
const SIZE = { w: 640, h: 360 };

/** Converts every piece to 640x360 H.264 at 30 fps and 48 kHz stereo AAC, then joins them: for pieces that differ. */
function convertArgs(pieces: WholePiece[], shapes: { video: string | null; audio: string | null }[], url: (i: number) => string, out: string): string[] {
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
  // ultrafast: about twice as fast as veryfast (two minutes of 640x360 in 1.6 s against 3.4 s on one thread of an M-series
  // core), so an hour should fit in a Function's 300 s even on a vCPU three times slower (not measured there). The bitrate
  // cap keeps the larger output in check.
  if (withVideo) args.push("-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-maxrate", "700k", "-bufsize", "1400k", "-pix_fmt", "yuv420p");
  args.push("-map", "[a]", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "-f", "mp4", out);
  return args;
}

/** How far back the maintenance job looks for an interview whose file is still missing. After that, a download makes it. */
const LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * For the maintenance job (the daily cron on Vercel, the local timer elsewhere): makes the file of recently ended interviews
 * whose request-time attempt did not finish. Checks at most 20, makes at most `limit`.
 */
export async function saveDueWholes(db: Db, opts: { now?: Date; limit?: number } = {}): Promise<number> {
  if (!getStore() || !ffmpegPath()) return 0;
  const now = opts.now ?? new Date();
  const piece = (states: ("ready" | "open" | "uploaded")[]) =>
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
        exists(piece(["ready"])),
        notExists(piece(["open", "uploaded"])),
      ),
    )
    .orderBy(desc(candidates.completedAt))
    .limit(20);
  let saved = 0;
  for (const { id } of due) {
    if (saved >= (opts.limit ?? 2)) break;
    try {
      if ((await saveWhole(db, id)).state === "saved") saved += 1;
    } catch (error) {
      logError("recording.whole", error);
    }
  }
  return saved;
}
