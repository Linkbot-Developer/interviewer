import { describe, expect, it } from "vitest";
import { parsePlain, parseSrt, parseVtt } from "@/lib/meetings/transcripts/parse";
import { LARK_SRT, TEAMS_EXPORT, ZOOM_VTT } from "./transcript-samples";

const TEAMS_DOC_SAMPLE = `WEBVTT

00:00:16.246 --> 00:00:17.726
<v User Name>This is a transcript test.</v>
`;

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
