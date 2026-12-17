import { describe, expect, it } from "vitest";
import { speakersOf, toTurns } from "@/lib/meetings/transcripts/parse";
import type { TranscriptSegment } from "@/lib/meetings/transcript-types";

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
