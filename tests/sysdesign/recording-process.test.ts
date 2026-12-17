// Interview recording: real processing of pieces with ffmpeg on the disk store (an MP4 piece copied, a WebM piece
// converted, a missed interviewer sentence mixed back in), retries, and erasure of the files.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { blobDeletions, recordingPieces } from "@/lib/db/schema";
import { CLAIM_LEASE_MS } from "@/lib/recording/config";
import { flushDeletions } from "@/lib/recording/erase";
import { probe } from "@/lib/recording/ffmpeg";
import { processPending, processPiece } from "@/lib/recording/process";
import { loadRecording } from "@/lib/recording/review";
import { pieceRawPath } from "@/lib/recording/store-paths";
import { deleteCandidateData } from "@/lib/retention";
import { signSentence } from "@/lib/voice/sentence";
import { db, dir, ff, make, pieceRow, startedCandidate, store, storeRoot, uploadPiece, useRecordingDb } from "./recording-fixture";

let toneWav: Uint8Array = new Uint8Array();
vi.mock("@/lib/voice/tts", () => ({ synthesize: vi.fn(async () => ({ audio: toneWav, mediaType: "audio/wav" })) }));

useRecordingDb();

describe.skipIf(!ff)("processing a piece (ffmpeg, disk store)", () => {
  const inMp4 = path.join(dir, "in.mp4");
  beforeAll(() => {
    make(["-f", "lavfi", "-i", "sine=frequency=600:sample_rate=48000", "-t", "1", path.join(dir, "tone.wav")]);
    toneWav = new Uint8Array(readFileSync(path.join(dir, "tone.wav")));
    make(["-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000", "-t", "8", "-c:v", "libx264", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", inMp4]);
  });
  beforeEach(() => vi.clearAllMocks());

  it("an MP4 piece is copied into a seekable single-file HLS piece; the raw upload is deleted", async () => {
    const c = await startedCandidate();
    const id = await uploadPiece(c.id, inMp4, "mp4");
    expect(await processPiece(db, id)).toBe("ready");
    const row = await pieceRow(id);
    expect(row.state).toBe("ready");
    expect(row.rawPath).toBeNull();
    expect(row.durationMs).toBeGreaterThan(7_000);
    expect(row.playlist!.fragments.length).toBeGreaterThanOrEqual(2);
    expect(row.startedAt!.getTime()).toBe(row.endedAt!.getTime() - row.durationMs!);
    expect(existsSync(path.join(storeRoot(), row.path!))).toBe(true);
    expect(existsSync(path.join(storeRoot(), pieceRawPath(c.id, id, "mp4")))).toBe(false);
    const [len, start] = row.playlist!.map.split("@").map(Number) as [number, number];
    const head = await store().read(row.path!, `bytes=${start}-${start + len - 1}`);
    expect(head!.status).toBe(206);
    const bytes = Buffer.from(await new Response(head!.body).arrayBuffer());
    expect(bytes.length).toBe(len);
    expect(bytes.subarray(4, 8).toString()).toBe("ftyp");
  });

  it("two processes racing for one piece: only one works on it, and a frozen run's claim is taken over after the lease", async () => {
    const c = await startedCandidate();
    const id = await uploadPiece(c.id, inMp4, "mp4");
    const results = await Promise.all([processPiece(db, id), processPiece(db, id)]);
    expect(results.sort()).toEqual(["ready", "skipped"]);
    expect((await pieceRow(id)).attempts).toBe(1);

    const held = await uploadPiece(c.id, inMp4, "mp4", { claimedAt: new Date(), attempts: 1 });
    expect(await processPiece(db, held)).toBe("skipped");
    await db.update(recordingPieces).set({ claimedAt: new Date(Date.now() - CLAIM_LEASE_MS - 1_000) }).where(eq(recordingPieces.id, held));
    expect(await processPiece(db, held)).toBe("ready");
  });

  it("maintenance leaves a just-uploaded piece to the request that completed it", async () => {
    const c = await startedCandidate();
    const fresh = await uploadPiece(c.id, inMp4, "mp4", { endedAt: new Date(), createdAt: new Date(Date.now() - 130_000) });
    expect(await processPending(db, { limit: 50 })).toBeGreaterThanOrEqual(0);
    const row = await pieceRow(fresh);
    expect(row.state).toBe("uploaded");
    expect(row.attempts).toBe(0);
  });

  it("a WebM piece (Firefox) becomes H.264 with AAC", async () => {
    const c = await startedCandidate();
    const src = path.join(dir, "in.webm");
    make(["-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000", "-t", "4", "-c:v", "libvpx", "-b:v", "300k", "-c:a", "libopus", src]);
    const id = await uploadPiece(c.id, src, "webm");
    expect(await processPiece(db, id)).toBe("ready");
    const local = path.join(dir, "check.m4s");
    await store().download((await pieceRow(id)).path!, local);
    expect(await probe(local)).toEqual({ video: "h264", audio: "aac" });
  });

  it("a sentence the browser could not record is recreated only when its signature checks out", async () => {
    const c = await startedCandidate();
    const src = path.join(dir, "quiet.mp4");
    make(["-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src]);
    const good = { seq: 3, n: 0, text: "Tell me about a hard bug.", offsetMs: 1000 };
    const sig = signSentence({ candidateId: c.id, ...good })!;
    const forged = { seq: 3, n: 1, text: "Something the server never said.", offsetMs: 2000, sig: "AAAA" };
    const id = await uploadPiece(c.id, src, "mp4", { unmixed: [{ ...good, sig }, forged] });
    const { synthesize } = await import("@/lib/voice/tts");
    expect(await processPiece(db, id)).toBe("ready");
    expect(vi.mocked(synthesize)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(synthesize).mock.calls[0]![0]).toBe(good.text);
    const row = await pieceRow(id);
    expect(row.filled).toBe(1);
    expect(row.unmixed).toEqual([]);
  });

  it("a piece that cannot be processed is retried, then shown as missing, and its upload deleted", async () => {
    const c = await startedCandidate();
    const junk = path.join(dir, "junk.mp4");
    writeFileSync(junk, "not a video");
    const id = await uploadPiece(c.id, junk, "mp4");
    for (let i = 0; i < 4; i++) expect(await processPiece(db, id)).toBe("retry");
    expect(await processPiece(db, id)).toBe("failed");
    expect(await processPiece(db, id)).toBe("skipped");
    expect((await loadRecording(db, c.id)).missing).toBe(1);
    await flushDeletions(db);
    expect(existsSync(path.join(storeRoot(), pieceRawPath(c.id, id, "mp4")))).toBe(false);
  });

  it("erasing the candidate deletes the pieces' rows and files, and a late upload to the folder too", async () => {
    const c = await startedCandidate();
    const id = await uploadPiece(c.id, inMp4, "mp4");
    await processPiece(db, id);
    const file = path.join(storeRoot(), (await pieceRow(id)).path!);
    expect(existsSync(file)).toBe(true);
    await deleteCandidateData(db, c.id, "test", "candidate asked");
    expect(await db.select().from(recordingPieces).where(eq(recordingPieces.candidateId, c.id))).toEqual([]);
    expect(existsSync(file)).toBe(false);
    await store().write(pieceRawPath(c.id, "late1", "mp4"), inMp4, "video/mp4");
    await flushDeletions(db, { now: new Date(Date.now() + 16 * 60 * 1000) });
    expect(existsSync(path.join(storeRoot(), "rec", c.id))).toBe(false);
    expect(await db.select().from(blobDeletions).where(eq(blobDeletions.path, `rec/${c.id}/`))).toEqual([]);
  });
});
