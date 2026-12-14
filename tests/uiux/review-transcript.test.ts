import { describe, expect, it } from "vitest";
import { evidenceSpans, provenanceCaption, searchSpans, transcriptBarNote, type Span } from "@/components/review/transcript-parts";

const text = (spans: Span[]) => spans.map((s) => s.text).join("");

describe("provenanceCaption (M3, sysdesign strings exact)", () => {
  it("says nothing for the default source and for imported turns", () => {
    expect(provenanceCaption("voice", "voice")).toBeNull();
    expect(provenanceCaption("text", "text")).toBeNull();
    expect(provenanceCaption(null, "voice")).toBeNull();
  });
  it("uses the exact strings for non-default sources", () => {
    expect(provenanceCaption("device", "voice")).toBe("Transcribed on the candidate's device, not checked by the server");
    expect(provenanceCaption("text", "voice")).toBe("Typed by the candidate");
    expect(provenanceCaption("voice", "text")).toBe("Transcribed by the server");
  });
});

describe("transcriptBarNote", () => {
  it("appears once, only when some candidate turn is device-transcribed", () => {
    expect(transcriptBarNote([{ role: "candidate", source: "voice" }])).toBeNull();
    expect(transcriptBarNote([{ role: "candidate", source: "voice" }, { role: "candidate", source: "device" }])).toBe(
      "Some answers were transcribed on the candidate's device and not checked by the server.",
    );
    expect(transcriptBarNote([{ role: "interviewer", source: "device" }])).toBeNull();
  });
});

describe("offsets after a letter whose lower case is longer (r1 S3)", () => {
  it("marks the quoted words, not the ones shifted by İ", () => {
    const spans = evidenceSpans("İstanbul is where I worked", ["worked"]);
    expect(spans.filter((s) => s.evidence).map((s) => s.text)).toEqual(["worked"]);
  });
  it("search hits stay aligned too", () => {
    const hits = searchSpans(evidenceSpans("İstanbul is where I worked", []), "worked").filter((s) => s.hit);
    expect(hits.map((s) => s.text)).toEqual(["worked"]);
  });
});

describe("evidenceSpans", () => {
  it("marks the quoted words and keeps every character", () => {
    const t = "Well, I cut the settings screen from forty fields to eight. Then we tested it.";
    const spans = evidenceSpans(t, ["I cut the settings screen from forty fields to eight"]);
    expect(text(spans)).toBe(t);
    expect(spans.filter((s) => s.evidence).map((s) => s.text)).toEqual(["I cut the settings screen from forty fields to eight"]);
  });
  it("finds a quote regardless of case and leaves unfound quotes unmarked", () => {
    const spans = evidenceSpans("We SHIPPED it in May.", ["shipped it", "not in the text"]);
    expect(spans.filter((s) => s.evidence).map((s) => s.text)).toEqual(["SHIPPED it"]);
  });
  it("merges overlapping quotes", () => {
    const spans = evidenceSpans("alpha beta gamma delta", ["alpha beta gamma", "gamma delta"]);
    expect(spans.filter((s) => s.evidence).map((s) => s.text)).toEqual(["alpha beta gamma delta"]);
  });
  it("returns one plain span with no quotes", () => {
    expect(evidenceSpans("hello", [])).toEqual([{ text: "hello", evidence: false, hit: false }]);
  });
});

describe("searchSpans", () => {
  it("flags search hits on top of evidence spans without losing either", () => {
    const base = evidenceSpans("I tested the orchid tool well", ["tested the orchid tool"]);
    const spans = searchSpans(base, "orchid");
    expect(text(spans)).toBe("I tested the orchid tool well");
    expect(spans.filter((s) => s.hit).map((s) => s.text)).toEqual(["orchid"]);
    const hit = spans.find((s) => s.hit)!;
    expect(hit.evidence).toBe(true);
  });
  it("does nothing for an empty query", () => {
    const base = evidenceSpans("abc", []);
    expect(searchSpans(base, "")).toEqual(base);
  });
});
