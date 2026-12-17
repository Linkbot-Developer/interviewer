import { describe, expect, it, vi } from "vitest";
import { parsePlain, parseSrt, parseTranscriptFile, parseVtt } from "@/lib/meetings/transcripts/parse";
import { TranscriptError } from "@/lib/meetings/transcript-types";
import { LARK_SRT, TEAMS_EXPORT, ZOOM_VTT } from "./transcript-samples";

function cue(i: number, speaker = "A"): string {
  const s = i * 10;
  const ts = (n: number) => `${String(Math.floor(n / 3600)).padStart(2, "0")}:${String(Math.floor((n % 3600) / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}.000`;
  return `${i}\n${ts(s)} --> ${ts(s + 5)}\n${speaker}: word${i}\n`;
}

describe("parseTranscriptFile", () => {
  it("picks the parser by extension", () => {
    expect(parseTranscriptFile("call.vtt", ZOOM_VTT)).toEqual(parseVtt(ZOOM_VTT));
    expect(parseTranscriptFile("CALL.SRT", LARK_SRT)).toEqual(parseSrt(LARK_SRT));
    expect(parseTranscriptFile("call.txt", "A: hi\nB: yo\n")).toEqual(parsePlain("A: hi\nB: yo\n"));
  });

  it("sniffs WebVTT and SRT inside a .txt or extensionless file", () => {
    expect(parseTranscriptFile("notes.txt", TEAMS_EXPORT)).toEqual(parseVtt(TEAMS_EXPORT));
    expect(parseTranscriptFile("download", "﻿" + TEAMS_EXPORT)).toEqual(parseVtt(TEAMS_EXPORT));
    expect(parseTranscriptFile("notes.txt", LARK_SRT)).toEqual(parseSrt(LARK_SRT));
  });

  it("sniffs a header-less VTT by its dotted timestamps", () => {
    const text = "00:00:01.000 --> 00:00:02.000\nAnn: hi\n";
    expect(parseTranscriptFile("x.txt", text)).toEqual(parseVtt(text));
  });

  function bad(name: string, content: string): TranscriptError {
    try {
      parseTranscriptFile(name, content);
    } catch (e) {
      expect(e).toBeInstanceOf(TranscriptError);
      return e as TranscriptError;
    }
    throw new Error("expected TranscriptError");
  }

  it("rejects empty and whitespace-only files", () => {
    for (const content of ["", "   \n\r\n\t", "﻿"]) {
      const e = bad("a.vtt", content);
      expect(e.kind).toBe("bad_ref");
      expect(e.message).toMatch(/empty/i);
    }
  });

  it("rejects text that is not a transcript, without echoing it", () => {
    const prose = "This quarterly report covers revenue growth across all regions and is not a transcript.";
    const e = bad("report.txt", prose);
    expect(e.kind).toBe("bad_ref");
    expect(e.message).not.toContain("quarterly");
    expect(e.message).not.toContain("report.txt");
  });

  it("rejects binary content", () => {
    const e = bad("scan.pdf", "%PDF-1.7\u0000\u0001\u0002 binary");
    expect(e.kind).toBe("bad_ref");
  });

  it("rejects a .vtt or .srt file that holds no cues", () => {
    expect(bad("a.vtt", "WEBVTT\n\nnothing else").kind).toBe("bad_ref");
    expect(bad("a.srt", "hello world").kind).toBe("bad_ref");
  });

  it("rejects input over 2,000,000 characters", () => {
    const e = bad("big.txt", "A: " + "x".repeat(2_000_000));
    expect(e.kind).toBe("bad_ref");
    expect(e.message).toMatch(/too large/i);
    expect(() => parseTranscriptFile("big.txt", "A: " + "x".repeat(1_999_990))).not.toThrow();
  });

  it("rejects more than 20,000 segments and accepts exactly 20,000", () => {
    const build = (n: number) => "WEBVTT\n\n" + Array.from({ length: n }, (_, i) => cue(i + 1, `S${(i % 2) + 1}`)).join("\n");
    const e = bad("long.vtt", build(20_001));
    expect(e.kind).toBe("bad_ref");
    expect(e.message).toMatch(/too many/i);
    expect(parseTranscriptFile("long.vtt", build(20_000))).toHaveLength(20_000);
  });

  it("handles maximum-size input full of unclosed tags without stalling", () => {
    const head = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n";
    expect(() => parseTranscriptFile("a.vtt", head + "<v a".repeat(450_000))).not.toThrow(TranscriptError);
    expect(() => parseTranscriptFile("a.vtt", head + "<a".repeat(900_000))).not.toThrow(TranscriptError);
  });

  it("never writes transcript text to the console", () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      parseTranscriptFile("a.vtt", ZOOM_VTT);
      expect(() => parseTranscriptFile("a.txt", "secret prose with no speaker")).toThrow(TranscriptError);
      for (const s of spies) expect(s).not.toHaveBeenCalled();
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});
