// Interview recording, the pure parts: recordable types, the timeline, playlists, captions and store paths.
import { describe, expect, it } from "vitest";
import { baseType, isUploadType, pickRecordingType } from "@/lib/recording/config";
import { buildCaptions, buildPlaylist, parsePiecePlaylist } from "@/lib/recording/playlist";
import { parseRange } from "@/lib/recording/store-disk";
import { assertPath, pieceFilePath, pieceRawPath } from "@/lib/recording/store-paths";
import { placePieces, turnAt, turnStart, turnStarts } from "@/lib/recording/timeline";

const t0 = new Date("2026-12-01T10:00:00Z");

describe("types the browser may record and upload", () => {
  it("prefers MP4 with H.264 and AAC, falls back to WebM, and to sound only", () => {
    expect(pickRecordingType(() => true, true)).toBe("video/mp4;codecs=avc1,mp4a.40.2");
    expect(pickRecordingType((t) => t.startsWith("video/webm"), true)).toBe("video/webm;codecs=vp9,opus");
    expect(pickRecordingType((t) => t.startsWith("audio/webm"), false)).toBe("audio/webm;codecs=opus");
    expect(pickRecordingType(() => false, true)).toBeNull();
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
    { id: "b", startedAt: s(120_300), durationMs: 120_000, hasVideo: true, filled: 0 },
    { id: "c", startedAt: s(300_000), durationMs: 60_000, hasVideo: true, filled: 0 },
    { id: "x", startedAt: null, durationMs: null, hasVideo: true, filled: 0 },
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
    expect(turnStart(placed, { seq: 3, role: "interviewer", at: s(270_000), durationMs: null, text: "" })).toBe(240);
    expect(turnStart(placed, { seq: 4, role: "interviewer", at: null, durationMs: null, text: "" })).toBeNull();
  });
  it("turn starts never go backwards, and the playing turn is the last one started", () => {
    const { placed } = placePieces(pieces);
    const starts = turnStarts(placed, [
      { seq: 1, role: "interviewer", at: s(10_000), durationMs: null, text: "" },
      { seq: 2, role: "candidate", at: s(12_000), durationMs: 30_000, text: "" },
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
