import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, asc, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { candidates, jobs, recordingPieces, settings, type UnmixedSentence } from "@/lib/db/schema";
import { logError, logInfo } from "@/lib/log";
import { verifySentence } from "@/lib/voice/sentence";
import { synthesize } from "@/lib/voice/tts";
import { CLAIM_LEASE_MS, MAX_PROCESS_ATTEMPTS } from "./config";
import { queueDeletion, flushDeletions } from "./erase";
import { ffmpeg, ffmpegPath, probe } from "./ffmpeg";
import { parsePiecePlaylist, playlistDurationMs } from "./playlist";
import { getStore, pieceFilePath } from "./store";

export type ProcessOutcome = "ready" | "retry" | "failed" | "skipped";

/** A file kept past retention only by a bug is deleted by the store itself this many days after the retention date. */
export const TTL_MARGIN_DAYS = 30;

/**
 * Turns one uploaded piece into a seekable HLS fMP4 file and records its place in the playlist. Each piece is about two
 * minutes, so this is seconds of work at most (the spike: 0.07 s to remux an MP4 piece, under 6 s on one core to convert a
 * Firefox WebM piece). Idempotent; the maintenance job retries a piece left `uploaded`.
 *
 * Interviewer sentences the browser could not put in the recording (it spoke them with its own voice, or the speech
 * request failed) are recreated with server speech and mixed in where they were said. Only a sentence whose signature
 * this server issued for this candidate is ever spoken: the browser says where, never what.
 */
export async function processPiece(db: Db, pieceId: string): Promise<ProcessOutcome> {
  const store = getStore();
  // Without ffmpeg here, no attempt is spent: the piece waits for a function that has it.
  if (!store || !ffmpegPath()) return "retry";
  // Claim it, for this process only: the request that completed the piece and a maintenance run elsewhere must not both
  // work on it. A claim older than CLAIM_LEASE_MS is from a run that died or was frozen, and may be taken over. One attempt
  // is counted per claim, so a piece that keeps failing stops being retried.
  const now = new Date();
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
  if (!piece?.rawPath) return "skipped";
  const [row] = await db
    .select({ id: candidates.id, deletedAt: candidates.deletedAt, language: jobs.language })
    .from(candidates)
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(eq(candidates.id, piece.candidateId));
  if (!row || row.deletedAt) {
    // Erased while the piece was on its way. The erasure's own sweep removes the row; the file goes now.
    await queueDeletion(db, [piece.rawPath]);
    return "skipped";
  }
  const [cfg] = await db.select({ retentionDays: settings.retentionDays }).from(settings).where(eq(settings.id, 1));
  const ttlDays = (cfg?.retentionDays ?? 30) + TTL_MARGIN_DAYS;
  const lastTry = piece.attempts >= MAX_PROCESS_ATTEMPTS;

  const dir = await mkdtemp(path.join(tmpdir(), "rec-"));
  try {
    const ext = piece.rawPath.split(".").pop() ?? "bin";
    const raw = path.join(dir, `raw.${ext}`);
    await store.download(piece.rawPath, raw);
    const streams = await probe(raw);
    if (!streams.audio && !streams.video) throw new Error("the piece has no audio or video");

    const fills = await recreateSentences(row.id, row.language, piece.unmixed ?? [], dir, lastTry);
    const args: string[] = ["-i", raw];
    for (const f of fills) args.push("-i", f.file);
    if (streams.video) {
      // H.264 is copied untouched; anything else (Firefox records VP8/VP9) becomes H.264, which every browser plays.
      args.push("-map", "0:v:0");
      if (streams.video === "h264") args.push("-c:v", "copy");
      else args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-maxrate", "700k", "-bufsize", "1400k", "-pix_fmt", "yuv420p");
    }
    if (streams.audio) {
      if (fills.length > 0) {
        const delayed = fills.map((f, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.max(0, Math.round(f.offsetMs))}:all=1[f${i}]`);
        const inputs = ["[0:a]", ...fills.map((_, i) => `[f${i}]`)].join("");
        args.push("-filter_complex", `${delayed.join(";")};${inputs}amix=inputs=${fills.length + 1}:normalize=0:duration=first[a]`, "-map", "[a]");
      } else {
        args.push("-map", "0:a:0");
      }
      // Always AAC: Chrome may record Opus in MP4, Firefox Opus in WebM; AAC in fMP4 plays in every browser. Cheap (audio only).
      args.push("-c:a", "aac", "-b:a", "96k");
    }
    const out = path.join(dir, "out.m3u8");
    args.push("-f", "hls", "-hls_segment_type", "fmp4", "-hls_flags", "single_file", "-hls_time", "6", "-hls_playlist_type", "vod", out);
    await ffmpeg(args, 120_000);

    const playlist = parsePiecePlaylist(await readFile(out, "utf8"));
    const durationMs = playlistDurationMs(playlist);
    const file = path.join(dir, "out.m4s");
    const target = pieceFilePath(piece.candidateId, piece.id);
    await store.write(target, file, streams.video ? "video/mp4" : "audio/mp4", ttlDays);
    const bytes = (await readFile(file)).byteLength;
    const ended = piece.endedAt ?? piece.createdAt;

    // Only onto a candidate that still exists: an erasure that landed meanwhile wins, and the new file is queued for deletion.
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
      // Shown to the recruiter as a gap. The raw file is not kept past this point.
      await db.update(recordingPieces).set({ state: "failed", rawPath: null }).where(and(eq(recordingPieces.id, piece.id), eq(recordingPieces.claimedAt, now)));
      await queueDeletion(db, [piece.rawPath]);
      return "failed";
    }
    // Let go, so the next try need not wait for the lease.
    await db.update(recordingPieces).set({ claimedAt: null }).where(and(eq(recordingPieces.id, piece.id), eq(recordingPieces.claimedAt, now))).catch(() => {});
    return "retry";
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Server speech for the sentences the browser could not record. A sentence whose signature does not check out is
 * dropped. If speech fails the piece is retried later; on its last attempt it is kept without the sentence.
 */
async function recreateSentences(candidateId: string, language: string, unmixed: UnmixedSentence[], dir: string, lastTry: boolean) {
  const out: { file: string; offsetMs: number }[] = [];
  for (const [i, s] of unmixed.slice(0, 40).entries()) {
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

/** Pieces waiting for processing, oldest first: for the maintenance job, which retries what a request's after() missed. */
export async function processPending(db: Db, opts: { limit?: number; olderThanMs?: number; now?: Date } = {}): Promise<number> {
  // Maintenance also runs from routes whose function does not ship ffmpeg: those leave the pieces to one that does.
  if (!ffmpegPath()) return 0;
  const now = opts.now ?? new Date();
  const due = await db
    .select({ id: recordingPieces.id })
    .from(recordingPieces)
    // By when the piece was uploaded (endedAt), not when its row was made two minutes earlier: the completing request gets
    // the first go, and maintenance only takes what it left.
    .where(and(eq(recordingPieces.state, "uploaded"), lt(sql`coalesce(${recordingPieces.endedAt}, ${recordingPieces.createdAt})`, new Date(now.getTime() - (opts.olderThanMs ?? 60_000)))))
    .orderBy(asc(recordingPieces.createdAt))
    .limit(opts.limit ?? 10);
  let n = 0;
  for (const { id } of due) if ((await processPiece(db, id)) === "ready") n += 1;
  return n;
}
