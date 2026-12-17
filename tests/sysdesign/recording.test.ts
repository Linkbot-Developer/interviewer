// Interview recording: the pure parts (types, timeline, playlists, captions, paths), real processing with ffmpeg on the
// disk store (an MP4 piece copied, a WebM piece converted, a missed interviewer sentence mixed back in), erasure, and the
// gate (nothing records until legal sign-off and a ready server).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(path.join(tmpdir(), "rec-test-"));
process.env.RECORDING_STORE = "disk";
process.env.RECORDING_DIR = path.join(dir, "store");
process.env.SESSION_SECRET ||= "recording-test-secret-recording-test-secret-0123456789";

// Server speech for a recreated sentence: a short tone, as WAV, made once below.
let toneWav: Uint8Array = new Uint8Array();
vi.mock("@/lib/voice/tts", () => ({ synthesize: vi.fn(async () => ({ audio: toneWav, mediaType: "audio/wav" })) }));

import * as W from "@/components/candidate/wording";
import { openDb, type Db } from "@/lib/db";
import { blobDeletions, candidates, jobs, recordingPieces } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { createInvite } from "@/lib/invite";
import { recordingReadiness, sessionRecords } from "@/lib/recording/availability";
import { CLAIM_LEASE_MS, baseType, isUploadType, pickRecordingType } from "@/lib/recording/config";
import { flushDeletions, markLostPieces, queueDeletion, recordingPathsFor } from "@/lib/recording/erase";
import { ffmpegPath, probe } from "@/lib/recording/ffmpeg";
import { buildCaptions, buildPlaylist, parsePiecePlaylist } from "@/lib/recording/playlist";
import { processPending, processPiece } from "@/lib/recording/process";
import { loadRecording } from "@/lib/recording/review";
import { getStore } from "@/lib/recording/store";
import { parseRange } from "@/lib/recording/store-disk";
import { assertPath, isWholeFilePath, pieceFilePath, pieceRawPath, wholeFilePath } from "@/lib/recording/store-paths";
import { placePieces, turnAt, turnStart, turnStarts } from "@/lib/recording/timeline";
import { saveDueWholes, saveWhole } from "@/lib/recording/whole";
import { deleteCandidateData } from "@/lib/retention";
import { noticeVersionFor, noticeVersionOf, STAGES_NOTICE_SUFFIX } from "@/lib/stages/notice";
import { signSentence } from "@/lib/voice/sentence";

const ff = ffmpegPath();
const make = (args: string[]) => execFileSync(ff!, ["-hide_banner", "-v", "error", "-y", ...args]);

let db: Db;
const t0 = new Date("2026-12-01T10:00:00Z");
const jobIn = { title: "Backend Engineer", description: "Build services.", seniority: "Senior", lengthMinutes: 15 };

beforeAll(async () => {
  db = await openDb(":memory:");
  await db.insert(jobs).values({ id: "job1", ...jobIn, language: "en-US", status: "published", guide: templateGuide(jobIn), createdAt: t0, updatedAt: t0 });
  if (ff) {
    make(["-f", "lavfi", "-i", "sine=frequency=600:sample_rate=48000", "-t", "1", path.join(dir, "tone.wav")]);
    toneWav = new Uint8Array(readFileSync(path.join(dir, "tone.wav")));
    make(["-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000", "-t", "8", "-c:v", "libx264", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "in.mp4")]);
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
async function candidate() {
  const { candidate: c } = await createInvite(db, { jobId: "job1", name: "Sam Lee", email: `sam${++n}@example.com`, ttlDays: 7, now: t0 });
  await db.update(candidates).set({ status: "started", recording: "on" }).where(eq(candidates.id, c.id));
  return c;
}

describe("types the browser may record and upload", () => {
  it("prefers MP4 with H.264 and AAC, falls back to WebM, and to sound only", () => {
    expect(pickRecordingType(() => true, true)).toBe("video/mp4;codecs=avc1,mp4a.40.2");
    expect(pickRecordingType((t) => t.startsWith("video/webm"), true)).toBe("video/webm;codecs=vp9,opus");
    expect(pickRecordingType((t) => t.startsWith("audio/webm"), false)).toBe("audio/webm;codecs=opus");
    expect(pickRecordingType(() => false, true)).toBeNull();
    // A browser that throws on a type it does not know is treated as "no".
    const throwsOnAvc = (t: string) => {
      if (t.includes("avc1")) throw new Error("unknown");
      return t === "video/webm";
    };
    expect(pickRecordingType(throwsOnAvc, true)).toBe("video/webm");
  });
  it("uploads declare only the four container types", () => {
    expect(baseType("video/webm;codecs=vp8,opus")).toBe("video/webm");
    expect(isUploadType("video/mp4")).toBe(true);
    expect(isUploadType("text/html")).toBe(false);
    expect(isUploadType("video/quicktime")).toBe(false);
  });
});

describe("timeline", () => {
  const s = (ms: number) => new Date(t0.getTime() + ms);
  const pieces = [
    { id: "a", startedAt: s(0), durationMs: 120_000, hasVideo: true, filled: 0 },
    { id: "b", startedAt: s(120_300), durationMs: 120_000, hasVideo: true, filled: 0 }, // back to back (the restart)
    { id: "c", startedAt: s(300_000), durationMs: 60_000, hasVideo: true, filled: 0 }, // about a minute missing before it
    { id: "x", startedAt: null, durationMs: null, hasVideo: true, filled: 0 }, // not processed: left out
  ];
  it("joins back-to-back pieces, shows a real gap, and leaves out unprocessed pieces", () => {
    const { placed, gaps, totalS } = placePieces(pieces);
    expect(placed.map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(placed.map((p) => p.offset)).toEqual([0, 120, 240]);
    expect(gaps).toEqual([{ at: 240, missingMs: 300_000 - 240_300 }]);
    expect(totalS).toBe(300);
  });
  it("places an overlapping piece (a rejoin) after the earlier one rather than on top of it", () => {
    const { placed } = placePieces([pieces[0]!, { id: "o", startedAt: s(100_000), durationMs: 30_000, hasVideo: true, filled: 0 }]);
    expect(placed[1]!.start).toBe(placed[0]!.end);
  });
  it("a turn starts with a lead-in; a spoken answer is placed at its start, not its end", () => {
    const { placed } = placePieces(pieces);
    expect(turnStart(placed, { seq: 1, role: "interviewer", at: s(10_000), durationMs: null, text: "" })).toBeCloseTo(9.2, 5);
    expect(turnStart(placed, { seq: 2, role: "candidate", at: s(50_000), durationMs: 20_000, text: "" })).toBeCloseTo(29.2, 5);
    // A time inside the gap plays from the next piece.
    expect(turnStart(placed, { seq: 3, role: "interviewer", at: s(270_000), durationMs: null, text: "" })).toBe(240);
    expect(turnStart(placed, { seq: 4, role: "interviewer", at: null, durationMs: null, text: "" })).toBeNull();
  });
  it("turn starts never go backwards, and the playing turn is the last one started", () => {
    const { placed } = placePieces(pieces);
    const starts = turnStarts(placed, [
      { seq: 1, role: "interviewer", at: s(10_000), durationMs: null, text: "" },
      { seq: 2, role: "candidate", at: s(12_000), durationMs: 30_000, text: "" }, // answer length overstated
    ]);
    expect(starts[1]!.start).toBeGreaterThanOrEqual(starts[0]!.start!);
    expect(turnAt(starts, 5)).toBeNull();
    expect(turnAt(starts, 9.5)).toBe(2);
  });
});

describe("playlists and captions", () => {
  const ffmpegOut = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-TARGETDURATION:6",
    "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    '#EXT-X-MAP:URI="out.m4s",BYTERANGE="836@0"',
    "#EXTINF:6.000000,",
    "#EXT-X-BYTERANGE:450000@836",
    "out.m4s",
    "#EXTINF:2.500000,",
    "#EXT-X-BYTERANGE:180000@450836",
    "out.m4s",
    "#EXT-X-ENDLIST",
  ].join("\n");
  it("reads a single-file piece playlist and refuses one without byte ranges", () => {
    expect(parsePiecePlaylist(ffmpegOut)).toEqual({ map: "836@0", fragments: [{ duration: 6, range: "450000@836" }, { duration: 2.5, range: "180000@450836" }] });
    expect(() => parsePiecePlaylist(ffmpegOut.replace(',BYTERANGE="836@0"', ""))).toThrow(/byte range/);
  });
  it("joins pieces with a discontinuity and each piece's own init section, and refuses a forged range", () => {
    const p = parsePiecePlaylist(ffmpegOut);
    const m3u8 = buildPlaylist([{ id: "a", playlist: p }, { id: "b", playlist: p }], (id) => `/api/candidates/c1/recording/${id}`);
    expect(m3u8.match(/#EXT-X-DISCONTINUITY/g)).toHaveLength(1);
    expect(m3u8).toContain('#EXT-X-MAP:URI="/api/candidates/c1/recording/b",BYTERANGE="836@0"');
    expect(m3u8.trim().endsWith("#EXT-X-ENDLIST")).toBe(true);
    expect(() => buildPlaylist([{ id: "a", playlist: { map: "1@0\n#EXT-X-ENDLIST", fragments: [] } }], (id) => id)).toThrow();
  });
  it("captions cannot be broken by what was said", () => {
    const vtt = buildCaptions([{ start: 0, speaker: "Candidate", text: "a --> b\n\n<b>&" }, { start: 4, speaker: "Interviewer", text: "next" }], 10);
    expect(vtt.startsWith("WEBVTT")).toBe(true);
    expect(vtt).toContain("00:00:00.000 --> 00:00:04.000\nCandidate: a → b &lt;b>&amp;");
    expect(vtt).toContain("00:00:04.000 --> 00:00:10.000\nInterviewer: next");
  });
});

describe("store paths", () => {
  it("accepts only paths this server builds", () => {
    expect(pieceRawPath("cand_1", "p-1", "mp4")).toBe("rec/cand_1/raw/p-1.mp4");
    expect(pieceFilePath("cand_1", "p-1")).toBe("rec/cand_1/p-1.m4s");
    for (const bad of ["rec/../etc/passwd", "/etc/passwd", "other/x.mp4", "rec/a/../../x.mp4", "rec/a b/x.mp4", "rec/a/x.mp4?x=1"]) expect(() => assertPath(bad)).toThrow();
  });
  it("reads Range headers the way players send them", () => {
    expect(parseRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=900-", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=-100", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=0-5000", 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRange("bytes=1000-", 1000)).toBeNull();
    expect(parseRange("items=0-1", 1000)).toBeNull();
  });
});

describe("the gate and the notice", () => {
  const withEnv = async (vars: Record<string, string | undefined>, run: () => unknown) => {
    const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    const set = (v: Record<string, string | undefined>) => Object.entries(v).forEach(([k, x]) => (x === undefined ? delete process.env[k] : (process.env[k] = x)));
    set(vars);
    try {
      await run();
    } finally {
      set(before);
    }
  };
  const ready = { RECORDING_APPROVED_AT: "2026-11-01", ELEVENLABS_API_KEY: "test-key", FFMPEG_SHIPPED: "1" };
  const noSpeech = { ELEVENLABS_API_KEY: undefined, AI_GATEWAY_API_KEY: undefined, VERCEL_OIDC_TOKEN: undefined };

  it("nothing records without legal sign-off; the reason is plain and the setting is named apart from it", () =>
    withEnv({ ...ready, RECORDING_APPROVED_AT: undefined }, () => {
      expect(recordingReadiness().approved).toBe(false);
      expect(recordingReadiness().missing).toEqual([{ reason: "legal sign-off is not recorded", settings: "RECORDING_APPROVED_AT" }]);
      expect(sessionRecords("ai")).toBe(false);
    }));
  it("once the server is ready every AI interview is recorded, with no per-job switch; a meeting never is", () =>
    withEnv(ready, () => {
      expect(recordingReadiness()).toMatchObject({ ready: true, missing: [] });
      expect(sessionRecords("ai")).toBe(true);
      expect(sessionRecords("meeting")).toBe(false);
    }));
  it("the notice a candidate agrees to says the interview is recorded exactly when the server will record it", async () => {
    const c = await candidate();
    await withEnv(ready, async () => expect(await noticeVersionFor(db, c)).toContain("#rec.1.disk"));
    await withEnv({ ...ready, ...noSpeech }, async () => expect(await noticeVersionFor(db, c)).not.toContain("#rec."));
  });
  it("an unrecorded session's notice version is exactly today's; a recorded one says so, with the stage suffix last", () => {
    expect(noticeVersionOf("ai", false)).toBe(noticeVersionOf("ai", false, false));
    const rec = noticeVersionOf("ai", true, true);
    expect(rec).toContain("#rec.1.disk");
    expect(rec.endsWith(STAGES_NOTICE_SUFFIX)).toBe(true);
    // A meeting session is never recorded by this tool.
    expect(noticeVersionOf("meeting", false, true)).toBe(noticeVersionOf("meeting", false, false));
  });
  it("the recorded wording never says that video or audio is not saved, and the default wording is unchanged", () => {
    const ctx = { agency: "{agency}", days: 30, contact: null };
    const recorded = [
      ...W.captured(true).map((c) => c.text),
      W.IN_SHORT_MEDIA_RECORDED,
      W.whoSeesResult({ ...ctx, recorded: true }),
      W.keptFor({ ...ctx, recorded: true }).lead,
      W.flat(W.retentionAndRights({ ...ctx, recorded: true })),
      W.flat(W.stageRetentionAndRights({ ...ctx, recorded: true })),
      W.choiceStop(true),
    ].join(" ");
    expect(recorded).not.toMatch(/not save|not sent anywhere|did not save|does not store/i);
    expect(recorded).toMatch(/recorded/);
    expect(W.captured(false)).toBe(W.CAPTURED);
    expect(W.flat(W.retentionAndRights(ctx))).toContain("We did not save any video or audio.");
    expect(W.choiceStop(undefined)).toBe(W.CHOICE_STOP);
  });
});

describe.skipIf(!ff)("processing a piece (ffmpeg, disk store)", () => {
  const store = () => getStore()!;
  const root = () => process.env.RECORDING_DIR!;
  beforeEach(() => vi.clearAllMocks());

  async function uploaded(cid: string, file: string, ext: "mp4" | "webm", extra: Partial<typeof recordingPieces.$inferInsert> = {}) {
    const id = `p${++n}x${Date.now().toString(36)}`;
    const raw = pieceRawPath(cid, id, ext);
    await store().write(raw, file, `video/${ext}`);
    await db.insert(recordingPieces).values({ id, candidateId: cid, seq: n, rawPath: raw, mime: `video/${ext}`, hasVideo: true, state: "uploaded", endedAt: new Date(t0.getTime() + 60_000), createdAt: t0, ...extra });
    return id;
  }

  it("an MP4 piece is copied into a seekable single-file HLS piece; the raw upload is deleted", async () => {
    const c = await candidate();
    const id = await uploaded(c.id, path.join(dir, "in.mp4"), "mp4");
    expect(await processPiece(db, id)).toBe("ready");
    const [row] = await db.select().from(recordingPieces).where(eq(recordingPieces.id, id));
    expect(row!.state).toBe("ready");
    expect(row!.rawPath).toBeNull();
    expect(row!.durationMs).toBeGreaterThan(7_000);
    expect(row!.playlist!.fragments.length).toBeGreaterThanOrEqual(2);
    expect(row!.startedAt!.getTime()).toBe(row!.endedAt!.getTime() - row!.durationMs!);
    expect(existsSync(path.join(root(), row!.path!))).toBe(true);
    expect(existsSync(path.join(root(), pieceRawPath(c.id, id, "mp4")))).toBe(false);
    // The init section, read by byte range through the store, is an fMP4 header.
    const [len, start] = row!.playlist!.map.split("@").map(Number) as [number, number];
    const head = await store().read(row!.path!, `bytes=${start}-${start + len - 1}`);
    expect(head!.status).toBe(206);
    const bytes = Buffer.from(await new Response(head!.body).arrayBuffer());
    expect(bytes.length).toBe(len);
    expect(bytes.subarray(4, 8).toString()).toBe("ftyp");
  });

  it("two processes racing for one piece: only one works on it, and a frozen run's claim is taken over after the lease", async () => {
    const c = await candidate();
    const id = await uploaded(c.id, path.join(dir, "in.mp4"), "mp4");
    const results = await Promise.all([processPiece(db, id), processPiece(db, id)]);
    expect(results.sort()).toEqual(["ready", "skipped"]);
    const [row] = await db.select().from(recordingPieces).where(eq(recordingPieces.id, id));
    expect(row!.attempts).toBe(1);

    // A run that claimed a piece and then stopped (frozen instance): held for the lease, then another may take it.
    const held = await uploaded(c.id, path.join(dir, "in.mp4"), "mp4", { claimedAt: new Date(), attempts: 1 });
    expect(await processPiece(db, held)).toBe("skipped");
    await db.update(recordingPieces).set({ claimedAt: new Date(Date.now() - CLAIM_LEASE_MS - 1_000) }).where(eq(recordingPieces.id, held));
    expect(await processPiece(db, held)).toBe("ready");
  });

  it("maintenance leaves a just-uploaded piece to the request that completed it", async () => {
    const c = await candidate();
    const fresh = await uploaded(c.id, path.join(dir, "in.mp4"), "mp4", { endedAt: new Date(), createdAt: new Date(Date.now() - 130_000) });
    expect(await processPending(db, { limit: 50 })).toBeGreaterThanOrEqual(0);
    const [row] = await db.select().from(recordingPieces).where(eq(recordingPieces.id, fresh));
    expect(row!.state).toBe("uploaded");
    expect(row!.attempts).toBe(0);
  });

  it("a WebM piece (Firefox) becomes H.264 with AAC", async () => {
    const c = await candidate();
    const src = path.join(dir, "in.webm");
    make(["-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000", "-t", "4", "-c:v", "libvpx", "-b:v", "300k", "-c:a", "libopus", src]);
    const id = await uploaded(c.id, src, "webm");
    expect(await processPiece(db, id)).toBe("ready");
    const [row] = await db.select().from(recordingPieces).where(eq(recordingPieces.id, id));
    const local = path.join(dir, "check.m4s");
    await store().download(row!.path!, local);
    expect(await probe(local)).toEqual({ video: "h264", audio: "aac" });
  });

  it("a sentence the browser could not record is recreated only when its signature checks out", async () => {
    const c = await candidate();
    const src = path.join(dir, "quiet.mp4");
    make(["-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src]);
    const good = { seq: 3, n: 0, text: "Tell me about a hard bug.", offsetMs: 1000 };
    const sig = signSentence({ candidateId: c.id, ...good })!;
    const forged = { seq: 3, n: 1, text: "Something the server never said.", offsetMs: 2000, sig: "AAAA" };
    const id = await uploaded(c.id, src, "mp4", { unmixed: [{ ...good, sig }, forged] });
    const { synthesize } = await import("@/lib/voice/tts");
    expect(await processPiece(db, id)).toBe("ready");
    expect(vi.mocked(synthesize)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(synthesize).mock.calls[0]![0]).toBe(good.text);
    const [row] = await db.select().from(recordingPieces).where(eq(recordingPieces.id, id));
    expect(row!.filled).toBe(1);
    expect(row!.unmixed).toEqual([]);
  });

  it("a piece that cannot be processed is retried, then shown as missing, and its upload deleted", async () => {
    const c = await candidate();
    const junk = path.join(dir, "junk.mp4");
    writeFileSync(junk, "not a video");
    const id = await uploaded(c.id, junk, "mp4");
    for (let i = 0; i < 4; i++) expect(await processPiece(db, id)).toBe("retry");
    expect(await processPiece(db, id)).toBe("failed");
    expect(await processPiece(db, id)).toBe("skipped");
    expect((await loadRecording(db, c.id)).missing).toBe(1);
    await flushDeletions(db);
    expect(existsSync(path.join(root(), pieceRawPath(c.id, id, "mp4")))).toBe(false);
  });

  it("erasing the candidate deletes the pieces' rows and files, and a late upload to the folder too", async () => {
    const c = await candidate();
    const id = await uploaded(c.id, path.join(dir, "in.mp4"), "mp4");
    await processPiece(db, id);
    const [row] = await db.select().from(recordingPieces).where(eq(recordingPieces.id, id));
    const file = path.join(root(), row!.path!);
    expect(existsSync(file)).toBe(true);
    await deleteCandidateData(db, c.id, "test", "candidate asked");
    expect(await db.select().from(recordingPieces).where(eq(recordingPieces.candidateId, c.id))).toEqual([]);
    expect(existsSync(file)).toBe(false);
    // A piece uploaded with a token issued just before the erasure: the folder is listed and emptied again later.
    await store().write(pieceRawPath(c.id, "late1", "mp4"), path.join(dir, "in.mp4"), "video/mp4");
    await flushDeletions(db, { now: new Date(Date.now() + 16 * 60 * 1000) });
    expect(existsSync(path.join(root(), "rec", c.id))).toBe(false);
    expect(await db.select().from(blobDeletions).where(eq(blobDeletions.path, `rec/${c.id}/`))).toEqual([]);
  });

  describe("the whole interview as one MP4", () => {
    // What the browser records: its camera, and one sound track in which the candidate's voice (300 Hz here) and the
    // interviewer's voice (1000 Hz) are already mixed.
    const mixed = () => {
      const file = path.join(dir, "mixed.mp4");
      if (!existsSync(file))
        make([
          ...["-f", "lavfi", "-i", "testsrc=size=320x180:rate=15", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000", "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000"],
          ...["-filter_complex", "[1:a][2:a]amix=inputs=2:normalize=0[a]", "-map", "0:v", "-map", "[a]", "-t", "6", "-c:v", "libx264", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", file],
        ]);
      return file;
    };
    const ffInfo = (file: string, ...args: string[]) => spawnSync(ff!, ["-hide_banner", "-nostdin", "-i", file, ...args], { encoding: "utf8" }).stderr;
    const describeFile = (file: string) => {
      const info = ffInfo(file);
      const [, h, m, s] = /Duration: (\d+):(\d+):([\d.]+)/.exec(info)!;
      return {
        seconds: Number(h) * 3600 + Number(m) * 60 + Number(s),
        video: [...info.matchAll(/Stream #0:\d+[^\n]*Video: ([a-z0-9]+)[^\n]*?, (\d+x\d+)/g)].map((v) => `${v[1]} ${v[2]}`),
        audio: [...info.matchAll(/Stream #0:\d+[^\n]*Audio: ([a-z0-9]+)/g)].map((a) => a[1]),
      };
    };
    /** Mean loudness, in dB, of a narrow band around one frequency. */
    const level = (file: string, hz: number) => Number(/mean_volume: (-?[\d.]+) dB/.exec(ffInfo(file, "-vn", "-af", `bandpass=f=${hz}:width_type=h:w=60,volumedetect`, "-f", "null", "-"))![1]);
    const local = (key: string) => path.join(root(), key);

    /** A candidate whose pieces were recorded back to back, from t0, each processed. */
    async function recorded(files: { file: string; seconds: number; hasVideo?: boolean }[]) {
      const c = await candidate();
      let at = t0.getTime();
      const ids: string[] = [];
      for (const f of files) {
        at += f.seconds * 1000;
        const id = await uploaded(c.id, f.file, "mp4", { endedAt: new Date(at), hasVideo: f.hasVideo ?? true });
        expect(await processPiece(db, id)).toBe("ready");
        ids.push(id);
      }
      return { c, ids };
    }
    const end = (cid: string) => db.update(candidates).set({ status: "completed", completedAt: new Date() }).where(eq(candidates.id, cid));

    it("is made once the interview has ended: one video and one sound track holding both voices, index first, copied not converted", async () => {
      const { c, ids } = await recorded([
        { file: mixed(), seconds: 6 },
        { file: mixed(), seconds: 6 },
      ]);
      expect(await saveWhole(db, c.id)).toEqual({ state: "waiting", key: wholeFilePath(c.id, ids) });
      expect((await store().list(`rec/${c.id}/`)).filter(isWholeFilePath)).toEqual([]);

      await end(c.id);
      const { state, key } = await saveWhole(db, c.id);
      expect(state).toBe("saved");
      expect(key).toBe(wholeFilePath(c.id, ids));
      const file = describeFile(local(key!));
      // The pieces' own 320x180 picture: a stream copy (a conversion would make it 640x360).
      expect(file.video).toEqual(["h264 320x180"]);
      expect(file.audio).toEqual(["aac"]);
      expect(file.seconds).toBeGreaterThan(11.5);
      expect(file.seconds).toBeLessThan(12.6);
      const quiet = level(local(key!), 2500);
      expect(level(local(key!), 300)).toBeGreaterThan(quiet + 20);
      expect(level(local(key!), 1000)).toBeGreaterThan(quiet + 20);
      const bytes = readFileSync(local(key!));
      expect(bytes.indexOf("moov")).toBeLessThan(bytes.indexOf("mdat"));

      // Rerun-safe: a second run finds the file under its name and leaves it alone.
      const written = statSync(local(key!)).mtimeMs;
      expect(await saveWhole(db, c.id)).toEqual({ state: "current", key });
      expect(statSync(local(key!)).mtimeMs).toBe(written);
    });

    it("a piece that arrives late gives a new file and the old one is deleted; erasing the candidate deletes the file", async () => {
      const { c, ids } = await recorded([{ file: mixed(), seconds: 6 }]);
      await end(c.id);
      const first = (await saveWhole(db, c.id)).key!;
      // The last piece is still on its way: nothing is made until it is processed.
      const late = await uploaded(c.id, mixed(), "mp4", { endedAt: new Date(t0.getTime() + 12_000) });
      expect((await saveWhole(db, c.id)).state).toBe("waiting");
      expect(await processPiece(db, late)).toBe("ready");
      const { state, key } = await saveWhole(db, c.id);
      expect(state).toBe("saved");
      expect(key).toBe(wholeFilePath(c.id, [...ids, late]));
      expect(existsSync(local(first))).toBe(false);
      expect(describeFile(local(key!)).seconds).toBeGreaterThan(11.5);

      await deleteCandidateData(db, c.id, "test", "candidate asked");
      expect(existsSync(local(key!))).toBe(false);
    });

    it("pieces that differ (one recorded without the camera) are converted to one picture size and joined", async () => {
      const voice = path.join(dir, "voice.mp4");
      make(["-f", "lavfi", "-i", "sine=frequency=300:sample_rate=44100", "-t", "4", "-c:a", "aac", voice]);
      const { c } = await recorded([
        { file: mixed(), seconds: 6 },
        { file: voice, seconds: 4, hasVideo: false },
      ]);
      await end(c.id);
      const { state, key } = await saveWhole(db, c.id);
      expect(state).toBe("saved");
      const file = describeFile(local(key!));
      expect(file.video).toEqual(["h264 640x360"]);
      expect(file.audio).toEqual(["aac"]);
      expect(file.seconds).toBeGreaterThan(9.5);
      expect(file.seconds).toBeLessThan(10.6);
    });

    it("the maintenance job makes the file of an interview that ended without it, once", async () => {
      const { c, ids } = await recorded([{ file: mixed(), seconds: 6 }]);
      await end(c.id);
      expect(await saveDueWholes(db, { limit: 5 })).toBe(1);
      expect(existsSync(local(wholeFilePath(c.id, ids)))).toBe(true);
      expect(await saveDueWholes(db, { limit: 5 })).toBe(0);
    });
  });
});

describe("a browser that cannot record", () => {
  it("leaves a marker the review page reads, with no file to play or delete", async () => {
    const c = await candidate();
    await db.insert(recordingPieces).values({ id: `unrec${++n}`, candidateId: c.id, seq: 0, state: "unrecorded", createdAt: t0 });
    expect(await loadRecording(db, c.id)).toMatchObject({ placed: [], pending: 0, missing: 0, unrecorded: true });
    expect(await recordingPathsFor(db, [c.id])).toEqual([]);
  });
});

describe("deletion queue and lost pieces", () => {
  it("a queued deletion is idempotent and goes when it is due", async () => {
    await queueDeletion(db, ["rec/nobody/x.m4s", "rec/nobody/x.m4s", null], 60_000, new Date(0));
    expect(await db.select().from(blobDeletions).where(eq(blobDeletions.path, "rec/nobody/x.m4s"))).toHaveLength(1);
    await flushDeletions(db, { now: new Date(1_000) });
    expect(await db.select().from(blobDeletions).where(eq(blobDeletions.path, "rec/nobody/x.m4s"))).toHaveLength(1);
    await flushDeletions(db, { now: new Date(120_000) });
    expect(await db.select().from(blobDeletions).where(eq(blobDeletions.path, "rec/nobody/x.m4s"))).toHaveLength(0);
  });
  it("a piece that never arrived after the interview ended becomes lost", async () => {
    const c = await candidate();
    const ended = new Date(Date.now() - 60_000);
    await db.update(candidates).set({ status: "completed", completedAt: ended }).where(eq(candidates.id, c.id));
    await db.insert(recordingPieces).values({ id: `open${n}`, candidateId: c.id, seq: 0, rawPath: pieceRawPath(c.id, `open${n}`, "mp4"), mime: "video/mp4", state: "open", createdAt: ended });
    expect(await markLostPieces(db, new Date(ended.getTime() + 5 * 60_000))).toBe(0);
    expect(await markLostPieces(db, new Date(ended.getTime() + 11 * 60_000))).toBe(1);
    const [row] = await db.select().from(recordingPieces).where(eq(recordingPieces.id, `open${n}`));
    expect(row!.state).toBe("lost");
  });
});
