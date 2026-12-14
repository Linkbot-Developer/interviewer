import { describe, expect, it, vi } from "vitest";
import {
  parsePlain,
  parseSrt,
  parseTranscriptFile,
  parseVtt,
  speakersOf,
  toTurns,
} from "@/lib/meetings/transcripts/parse";
import { TranscriptError, type TranscriptSegment } from "@/lib/meetings/transcript-types";

// Reconstructed from the Microsoft Graph "Get callTranscript content" example plus the cue-id
// layout Teams exports use (a "<guid>/<n>-<m>" line before each timing line).
const TEAMS_DOC_SAMPLE = `WEBVTT

00:00:16.246 --> 00:00:17.726
<v User Name>This is a transcript test.</v>
`;

const TEAMS_EXPORT = `WEBVTT

a1f2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/15-0
00:00:05.120 --> 00:00:09.480
<v Priya Raman>Thanks for joining. Could you walk me through your last role?</v>

a1f2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/16-0
00:00:10.000 --> 00:00:19.250
<v Dewi Lestari>Sure. I was a senior accountant at Meridian for four years,
handling the month-end close and the audit.</v>

a1f2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/17-0
00:01:02.000 --> 00:01:04.500
<v Priya Raman>Great &amp; what did you own end to end?</v>
`;

// Zoom cloud-recording transcript: numeric cue ids, "Name: text" in the cue body.
const ZOOM_VTT = `WEBVTT

1
00:00:03.210 --> 00:00:06.480
Priya Raman: Hi Dewi, can you hear me okay?

2
00:00:07.000 --> 00:00:08.900
Dewi Lestari: Yes, loud and clear.

3
00:00:15.000 --> 00:00:18.000
Priya Raman: Let's start with your background.
`;

// Lark Minutes srt export (need_speaker=true&need_timestamp=true): "Name: text" is the assumed
// placement; the public docs do not show an example body.
const LARK_SRT = `1
00:00:01,000 --> 00:00:04,000
Priya Raman: Welcome, and thanks for making the time.

2
00:00:04,500 --> 00:00:07,250
Dewi Lestari: Happy to be here.

3
01:02:03,456 --> 01:02:05,000
Dewi Lestari: One more thing.
`;

function cue(i: number, speaker = "A"): string {
  const s = i * 10;
  const ts = (n: number) => `${String(Math.floor(n / 3600)).padStart(2, "0")}:${String(Math.floor((n % 3600) / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}.000`;
  return `${i}\n${ts(s)} --> ${ts(s + 5)}\n${speaker}: word${i}\n`;
}

describe("parseVtt", () => {
  it("reads the Teams doc sample", () => {
    expect(parseVtt(TEAMS_DOC_SAMPLE)).toEqual([
      { speaker: "User Name", startMs: 16246, endMs: 17726, text: "This is a transcript test." },
    ]);
  });

  it("reads Teams cues with ids, multi-line text and entities", () => {
    const segs = parseVtt(TEAMS_EXPORT);
    expect(segs).toHaveLength(3);
    expect(segs[0]).toEqual({
      speaker: "Priya Raman",
      startMs: 5120,
      endMs: 9480,
      text: "Thanks for joining. Could you walk me through your last role?",
    });
    expect(segs[1]?.speaker).toBe("Dewi Lestari");
    expect(segs[1]?.text).toBe(
      "Sure. I was a senior accountant at Meridian for four years, handling the month-end close and the audit.",
    );
    expect(segs[2]?.startMs).toBe(62000);
    expect(segs[2]?.text).toBe("Great & what did you own end to end?");
  });

  it("reads Zoom style 'Name: text' cues with numeric ids", () => {
    expect(parseVtt(ZOOM_VTT)).toEqual([
      { speaker: "Priya Raman", startMs: 3210, endMs: 6480, text: "Hi Dewi, can you hear me okay?" },
      { speaker: "Dewi Lestari", startMs: 7000, endMs: 8900, text: "Yes, loud and clear." },
      { speaker: "Priya Raman", startMs: 15000, endMs: 18000, text: "Let's start with your background." },
    ]);
  });

  it("accepts mm:ss.mmm timestamps", () => {
    const segs = parseVtt("WEBVTT\n\n01:05.250 --> 01:07.000\n<v A>Hi</v>\n");
    expect(segs[0]).toMatchObject({ startMs: 65250, endMs: 67000 });
  });

  it("handles a BOM and CRLF line endings", () => {
    const text = "﻿" + ZOOM_VTT.replace(/\n/g, "\r\n");
    expect(parseVtt(text)).toEqual(parseVtt(ZOOM_VTT));
  });

  it("strips nested tags, timestamp tags and cue settings", () => {
    const text = `WEBVTT

00:00:01.000 --> 00:00:03.000 align:start position:0%
<v.loud Dewi Lestari><i><b>Hello</b></i> <00:00:02.000><c.yellow>there</c> &lt;friend&gt; &quot;ok&quot; it&#39;s</v>
`;
    expect(parseVtt(text)).toEqual([
      { speaker: "Dewi Lestari", startMs: 1000, endMs: 3000, text: `Hello there <friend> "ok" it's` },
    ]);
  });

  it("decodes entities once, so &amp;lt; stays a literal &lt;", () => {
    const segs = parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v A>&amp;lt;b&amp;gt;</v>\n");
    expect(segs[0]?.text).toBe("&lt;b&gt;");
  });

  it("splits a cue that carries several voice tags", () => {
    const text = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Ann>Hi.</v><v Bob>Hello.</v>\n";
    expect(parseVtt(text).map((s) => [s.speaker, s.text])).toEqual([
      ["Ann", "Hi."],
      ["Bob", "Hello."],
    ]);
  });

  it("uses 'Speaker' when a cue has no speaker", () => {
    const segs = parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nJust some words\n");
    expect(segs).toEqual([{ speaker: "Speaker", startMs: 1000, endMs: 2000, text: "Just some words" }]);
  });

  it("does not mistake a clock time for a speaker", () => {
    const segs = parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n10: 30 works for me\n");
    expect(segs[0]?.speaker).toBe("Speaker");
  });

  it("ignores NOTE, STYLE and REGION blocks and the header", () => {
    const text = `WEBVTT - exported

NOTE this is a comment
spanning two lines

STYLE
::cue { color: red }

00:00:01.000 --> 00:00:02.000
<v A>Only this</v>
`;
    expect(parseVtt(text).map((s) => s.text)).toEqual(["Only this"]);
  });

  it("merges same-speaker cues under 2 s apart, not 2 s or more", () => {
    const close = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:03.000
<v A>One</v>

00:00:04.999 --> 00:00:06.000
<v A>Two</v>
`);
    expect(close).toEqual([{ speaker: "A", startMs: 1000, endMs: 6000, text: "One Two" }]);

    const apart = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:03.000
<v A>One</v>

00:00:05.000 --> 00:00:06.000
<v A>Two</v>
`);
    expect(apart).toHaveLength(2);
  });

  it("does not merge different speakers", () => {
    const segs = parseVtt(`WEBVTT

00:00:01.000 --> 00:00:02.000
<v A>One</v>

00:00:02.100 --> 00:00:03.000
<v B>Two</v>
`);
    expect(segs.map((s) => s.speaker)).toEqual(["A", "B"]);
  });

  it("drops cues whose text is empty after cleaning", () => {
    const segs = parseVtt("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v A></v>\n\n00:00:03.000 --> 00:00:04.000\n<v A>Kept</v>\n");
    expect(segs.map((s) => s.text)).toEqual(["Kept"]);
  });

  it("returns nothing for text without cues", () => {
    expect(parseVtt("")).toEqual([]);
    expect(parseVtt("WEBVTT\n")).toEqual([]);
    expect(parseVtt("just a paragraph of prose")).toEqual([]);
  });
});

describe("parseSrt", () => {
  it("reads a Lark Minutes style export", () => {
    expect(parseSrt(LARK_SRT)).toEqual([
      { speaker: "Priya Raman", startMs: 1000, endMs: 4000, text: "Welcome, and thanks for making the time." },
      { speaker: "Dewi Lestari", startMs: 4500, endMs: 7250, text: "Happy to be here." },
      { speaker: "Dewi Lestari", startMs: 3723456, endMs: 3725000, text: "One more thing." },
    ]);
  });

  it("uses 'Speaker' when no name leads the text", () => {
    expect(parseSrt("1\n00:00:01,000 --> 00:00:02,000\nNo name here\n")).toEqual([
      { speaker: "Speaker", startMs: 1000, endMs: 2000, text: "No name here" },
    ]);
  });

  it("accepts a full-width colon after the speaker", () => {
    const segs = parseSrt("1\n00:00:01,000 --> 00:00:02,000\n李雷：你好\n");
    expect(segs[0]).toMatchObject({ speaker: "李雷", text: "你好" });
  });

  it("joins multi-line text and ignores index lines, BOM and CRLF", () => {
    const text = "﻿1\r\n00:00:01,000 --> 00:00:02,000\r\nAnn: first line\r\nsecond line\r\n\r\n2\r\n00:00:09,000 --> 00:00:10,000\r\nBob: later\r\n";
    expect(parseSrt(text).map((s) => [s.speaker, s.text])).toEqual([
      ["Ann", "first line second line"],
      ["Bob", "later"],
    ]);
  });

  it("strips tags such as <i> and font tags", () => {
    const segs = parseSrt('1\n00:00:01,000 --> 00:00:02,000\nAnn: <i>soft</i> <font color="#fff">words</font>\n');
    expect(segs[0]?.text).toBe("soft words");
  });
});

describe("parsePlain", () => {
  it("reads 'Name: text' lines with continuation lines", () => {
    const segs = parsePlain("Priya: Tell me about yourself.\nDewi: I am an accountant.\nI like audits.\nPriya: Thanks.\n");
    expect(segs.map((s) => [s.speaker, s.text])).toEqual([
      ["Priya", "Tell me about yourself."],
      ["Dewi", "I am an accountant. I like audits."],
      ["Priya", "Thanks."],
    ]);
  });

  it("takes startMs from a leading timestamp in several shapes", () => {
    const segs = parsePlain("[00:00:05] A: one\n01:10 B: two\n(1:02:03.5) A: three\n");
    expect(segs.map((s) => s.startMs)).toEqual([5000, 70000, 3723500]);
    expect(segs.map((s) => s.text)).toEqual(["one", "two", "three"]);
  });

  it("uses line index * 1000 when there is no timestamp", () => {
    const segs = parsePlain("A: one\n\n\n\nB: two\n");
    expect(segs.map((s) => s.startMs)).toEqual([0, 4000]);
  });

  it("gives leading unlabelled lines the speaker 'Speaker'", () => {
    const segs = parsePlain("Intro words\nA: hello\n");
    expect(segs.map((s) => [s.speaker, s.text])).toEqual([
      ["Speaker", "Intro words"],
      ["A", "hello"],
    ]);
  });

  it("handles CRLF and BOM", () => {
    expect(parsePlain("﻿A: hi\r\nB: yo\r\n").map((s) => s.speaker)).toEqual(["A", "B"]);
  });

  it("attaches lines under a bare 'Name:' to that speaker", () => {
    expect(parsePlain("Dewi:\nI worked at Meridian.\n").map((s) => [s.speaker, s.text])).toEqual([["Dewi", "I worked at Meridian."]]);
  });

  it("returns nothing for empty text", () => {
    expect(parsePlain("")).toEqual([]);
    expect(parsePlain("  \n\n ")).toEqual([]);
  });
});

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
      try {
        parseTranscriptFile("a.txt", "secret prose with no speaker");
      } catch {
        // expected
      }
      for (const s of spies) expect(s).not.toHaveBeenCalled();
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});

describe("speakersOf", () => {
  const segs: TranscriptSegment[] = [
    { speaker: "Priya", startMs: 0, text: "Hello there Dewi" },
    { speaker: "Dewi", startMs: 1000, text: "x".repeat(200) },
    { speaker: "Priya", startMs: 5000, text: "Next question please" },
    { speaker: "Dewi", startMs: 9000, text: "Answer" },
  ];

  it("orders by first appearance and counts segments and words", () => {
    const out = speakersOf(segs);
    expect(out.map((s) => s.speaker)).toEqual(["Priya", "Dewi"]);
    expect(out[0]).toEqual({ speaker: "Priya", segments: 2, words: 6, sample: "Hello there Dewi" });
    expect(out[1]).toMatchObject({ speaker: "Dewi", segments: 2, words: 2 });
  });

  it("takes the sample from the first segment, cut at 120 characters", () => {
    expect(speakersOf(segs)[1]?.sample).toBe("x".repeat(120));
  });

  it("returns an empty list for no segments", () => {
    expect(speakersOf([])).toEqual([]);
  });
});

describe("toTurns", () => {
  const segs: TranscriptSegment[] = [
    { speaker: "Priya", startMs: 1000, text: "Hello." },
    { speaker: "Priya", startMs: 9000, text: "Ready?" },
    { speaker: "Dewi", startMs: 12000, text: "Yes." },
    { speaker: "Sam", startMs: 13000, text: "Same here." },
    { speaker: "Dewi", startMs: 20000, text: "Right." },
  ];

  it("maps the candidate and merges consecutive same-role segments", () => {
    expect(toTurns(segs, "Dewi")).toEqual([
      { role: "interviewer", text: "Hello. Ready?", tMs: 1000 },
      { role: "candidate", text: "Yes.", tMs: 12000 },
      { role: "interviewer", text: "Same here.", tMs: 13000 },
      { role: "candidate", text: "Right.", tMs: 20000 },
    ]);
  });

  it("treats every other speaker as the interviewer, so two interviewers merge", () => {
    expect(toTurns(segs.slice(0, 2).concat({ speaker: "Sam", startMs: 10000, text: "Hi" }), "Dewi")).toEqual([
      { role: "interviewer", text: "Hello. Ready? Hi", tMs: 1000 },
    ]);
  });

  it("drops empty text and lets neighbours merge across it", () => {
    const turns = toTurns(
      [
        { speaker: "A", startMs: 0, text: "one" },
        { speaker: "B", startMs: 1, text: "   " },
        { speaker: "A", startMs: 2, text: "two" },
      ],
      "B",
    );
    expect(turns).toEqual([{ role: "interviewer", text: "one two", tMs: 0 }]);
  });

  it("marks everyone as interviewer when the candidate speaker is absent", () => {
    expect(toTurns(segs, "Nobody").every((t) => t.role === "interviewer")).toBe(true);
  });

  it("caps a turn at 8,000 characters at a word boundary", () => {
    const text = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(" ");
    const [turn] = toTurns([{ speaker: "Dewi", startMs: 0, text }], "Dewi");
    expect(turn!.text.length).toBeLessThanOrEqual(8000);
    expect(turn!.text.length).toBeGreaterThan(7900);
    expect(text.startsWith(turn!.text)).toBe(true);
    expect(text[turn!.text.length]).toBe(" ");
  });

  it("caps merged segments, and text with no spaces at exactly 8,000", () => {
    const [turn] = toTurns([{ speaker: "Dewi", startMs: 0, text: "字".repeat(9000) }], "Dewi");
    expect(turn!.text).toBe("字".repeat(8000));
    const merged = toTurns(
      [
        { speaker: "Dewi", startMs: 0, text: "a ".repeat(3000).trim() },
        { speaker: "Dewi", startMs: 1, text: "b ".repeat(3000).trim() },
      ],
      "Dewi",
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.text.length).toBeLessThanOrEqual(8000);
  });

  it("does not split a surrogate pair when cutting", () => {
    const [turn] = toTurns([{ speaker: "Dewi", startMs: 0, text: "a" + "😀".repeat(5000) }], "Dewi");
    expect(turn!.text).toBe("a" + "😀".repeat(3999));
  });

  it("returns an empty list for no segments", () => {
    expect(toTurns([], "Dewi")).toEqual([]);
  });
});
