import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, asc, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, jobs, recordingPieces, type UnmixedSentence } from "@/lib/db/schema";
import { logError, logInfo } from "@/lib/log";
import { verifySentence } from "@/lib/voice/sentence";
import { synthesize } from "@/lib/voice/tts";
import { CLAIM_LEASE_MS, MAX_PROCESS_ATTEMPTS, MAX_UNMIXED } from "./config";
import { queueDeletion, flushDeletions } from "./erase";
import { ffmpeg, ffmpegPath, probe } from "./ffmpeg";
import { parsePiecePlaylist, playlistDurationMs } from "./playlist";
import { getStore } from "./store";
import { pieceFilePath } from "./store-paths";

type ProcessOutcome = "ready" | "retry" | "failed" | "skipped";
type Streams = { video: string | null; audio: string | null };
type Fill = { file: string; offsetMs: number };

/** Claims an uploaded piece for this run and counts the attempt. Undefined when it is not claimable. */
async function claimPiece(db: Db, pieceId: string, now: Date) {
  const [piece] = await db
    .update(recordingPieces)
    .set({ attempts: sql`${recordingPieces.attempts} + 1`, claimedAt: now })
    .where(
      and(
        eq(recordingPieces.id, pieceId),
        eq(recordingPieces.state, "uploaded"),
        lt(recordingPieces.attempts, MAX_PROCESS_ATTEMPTS),
        or(isNull(recordingPieces.claimedAt), lt(recordingPieces.claimedAt, new Date(now.getTime() - CLAIM_LEASE_MS))),
      ),
    )
    .returning();
  return piece;
}

function audioArgs(fills: Fill[]): string[] {
  if (fills.length === 0) return ["-map", "0:a:0"];
  const delayed = fills.map((f, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.max(0, Math.round(f.offsetMs))}:all=1[f${i}]`);
  const inputs = ["[0:a]", ...fills.map((_, i) => `[f${i}]`)].join("");
  return ["-filter_complex", `${delayed.join(";")};${inputs}amix=inputs=${fills.length + 1}:normalize=0:duration=first[a]`, "-map", "[a]"];
}

/** The ffmpeg arguments that turn a raw piece, with its recreated sentences mixed in, into one HLS fMP4 file. */
function hlsArgs(raw: string, streams: Streams, fills: Fill[], out: string): string[] {
  const args = ["-i", raw];
  for (const f of fills) args.push("-i", f.file);
  if (streams.video) {
    args.push("-map", "0:v:0");
    if (streams.video === "h264") args.push("-c:v", "copy");
    else args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-maxrate", "700k", "-bufsize", "1400k", "-pix_fmt", "yuv420p");
  }
  if (streams.audio) args.push(...audioArgs(fills), "-c:a", "aac", "-b:a", "96k");
  args.push("-f", "hls", "-hls_segment_type", "fmp4", "-hls_flags", "single_file", "-hls_time", "6", "-hls_playlist_type", "vod", out);
  return args;
}

/** Turns one uploaded piece into a seekable HLS fMP4 file, with the interviewer sentences it lacked recreated and mixed in. */
export async function processPiece(db: Db, pieceId: string): Promise<ProcessOutcome> {
  const store = getStore();
  if (!store || !ffmpegPath()) return "retry";
  const now = new Date();
  const piece = await claimPiece(db, pieceId, now);
  if (!piece?.rawPath) return "skipped";
  const [row] = await db
    .select({ id: candidates.id, deletedAt: candidates.deletedAt, language: jobs.language })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(eq(candidates.id, piece.candidateId));
  if (!row || row.deletedAt) {
    await queueDeletion(db, [piece.rawPath]);
    return "skipped";
  }
  const lastTry = piece.attempts >= MAX_PROCESS_ATTEMPTS;

  const dir = await mkdtemp(path.join(tmpdir(), "rec-"));
  try {
    const ext = piece.rawPath.split(".").pop() ?? "bin";
    const raw = path.join(dir, `raw.${ext}`);
    await store.download(piece.rawPath, raw);
    const streams = await probe(raw);
    if (!streams.audio && !streams.video) throw new Error("the piece has no audio or video");

    const fills = await recreateSentences(row.id, row.language, piece.unmixed ?? [], dir, lastTry);
    const out = path.join(dir, "out.m3u8");
    await ffmpeg(hlsArgs(raw, streams, fills, out), 120_000);

    const playlist = parsePiecePlaylist(await readFile(out, "utf8"));
    const durationMs = playlistDurationMs(playlist);
    const file = path.join(dir, "out.m4s");
    const target = pieceFilePath(piece.candidateId, piece.id);
    await store.write(target, file, streams.video ? "video/mp4" : "audio/mp4");
    const { size: bytes } = await stat(file);
    const ended = piece.endedAt ?? piece.createdAt;

    const done = await db
      .update(recordingPieces)
      .set({
        path: target,
        rawPath: null,
        playlist,
        durationMs,
        bytes,
        hasVideo: Boolean(streams.video),
        startedAt: new Date(ended.getTime() - durationMs),
        unmixed: [],
        filled: fills.length,
        state: "ready",
      })
      .where(and(eq(recordingPieces.id, piece.id), eq(recordingPieces.state, "uploaded"), eq(recordingPieces.claimedAt, now), sql`EXISTS (SELECT 1 FROM candidates WHERE id = ${piece.candidateId} AND deleted_at IS NULL)`))
      .returning({ id: recordingPieces.id });
    await queueDeletion(db, done.length ? [piece.rawPath] : [piece.rawPath, target]);
    await flushDeletions(db).catch((error) => logError("recording.flush", error));
    if (done.length) logInfo("recording.piece", "piece ready", { seconds: Math.round(durationMs / 1000), filled: fills.length, transcoded: streams.video !== null && streams.video !== "h264" });
    return done.length ? "ready" : "skipped";
  } catch (error) {
    logError("recording.process", error, { attempt: piece.attempts });
    if (lastTry) {
      await db.update(recordingPieces).set({ state: "failed", rawPath: null }).where(and(eq(recordingPieces.id, piece.id), eq(recordingPieces.claimedAt, now)));
      await queueDeletion(db, [piece.rawPath]);
      return "failed";
    }
    await db.update(recordingPieces).set({ claimedAt: null }).where(and(eq(recordingPieces.id, piece.id), eq(recordingPieces.claimedAt, now))).catch(() => {});
    return "retry";
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Server speech files for the sentences the browser could not record, skipping any whose signature fails. A speech
 * failure throws, except on the last try, where that sentence is left out.
 */
async function recreateSentences(candidateId: string, language: string, unmixed: UnmixedSentence[], dir: string, lastTry: boolean): Promise<Fill[]> {
  const out: Fill[] = [];
  for (const [i, s] of unmixed.slice(0, MAX_UNMIXED).entries()) {
    if (!verifySentence(s.sig, { candidateId, seq: s.seq, n: s.n, text: s.text })) continue;
    try {
      const speech = await synthesize(s.text, language);
      const file = path.join(dir, `fill-${i}.mp3`);
      await writeFile(file, speech.audio);
      out.push({ file, offsetMs: s.offsetMs });
    } catch (error) {
      if (!lastTry) throw error;
      logError("recording.fill", error);
    }
  }
  return out;
}

/** Processes uploaded pieces older than `olderThanMs`, oldest first, and returns how many became ready. */
export async function processPending(db: Db, opts: { limit?: number; olderThanMs?: number; now?: Date } = {}): Promise<number> {
  if (!ffmpegPath()) return 0;
  const now = opts.now ?? new Date();
  const due = await db
    .select({ id: recordingPieces.id })
    .from(recordingPieces)
    .where(and(eq(recordingPieces.state, "uploaded"), lt(sql`coalesce(${recordingPieces.endedAt}, ${recordingPieces.createdAt})`, new Date(now.getTime() - (opts.olderThanMs ?? 60_000)))))
    .orderBy(asc(recordingPieces.createdAt))
    .limit(opts.limit ?? 10);
  let n = 0;
  for (const { id } of due) if ((await processPiece(db, id)) === "ready") n += 1;
  return n;
}
