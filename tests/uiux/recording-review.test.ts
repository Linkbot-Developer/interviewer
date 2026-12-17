// The review page of a recorded interview: the player in its own column, the transcript's times playing it, what it says
// when nothing could be recorded, and the job page's read-only recording status.
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { RecordingStatus } from "@/components/jobs/recording-status";
import { RecordingPlayer, RecordingReview, type RecordingProps } from "@/components/review/recording-review";
import { Transcript } from "@/components/transcript";

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

const recording: RecordingProps = {
  playlistUrl: "/api/candidates/c1/recording/index.m3u8?parts=1",
  captionsUrl: "/api/candidates/c1/recording/captions.vtt",
  downloadUrl: "/api/candidates/c1/recording/download",
  starts: [
    { seq: 1, start: 0 },
    { seq: 2, start: 4.2 },
  ],
  gaps: [],
  totalS: 95,
  pending: 0,
  missing: 0,
  unrecorded: false,
  recreated: false,
  audioOnly: false,
};

const lines = [
  { seq: 1, role: "interviewer" as const, text: "Tell me about a project.", tMs: 0, round: "Experience" },
  { seq: 2, role: "candidate" as const, text: "I cut the settings screen.", tMs: 5000, round: "Experience" },
  // Said before the recording had a piece for it: no place in the recording.
  { seq: 3, role: "candidate" as const, text: "And then I tested it.", tMs: 9000, round: "Experience" },
];
const transcript = h(Transcript, { lines, candidateName: "Priya", lang: "en-US" });

describe("a recorded interview's review", () => {
  it("turns each placed turn's time into a button that plays the recording, and leaves the others as text", () => {
    const out = html(h(RecordingReview, { recording, lang: "en-US", children: transcript }));
    expect(out).toContain('aria-label="Play the recording from 00:00, AI interviewer"');
    expect(out).toContain('aria-label="Play the recording from 00:05, Priya"');
    expect(out).not.toContain("Play the recording from 00:09");
    expect(out).toContain('id="turn-3"');
  });

  it("without a recording, the transcript's times are plain text", () => {
    const out = html(h(RecordingReview, { recording: null, lang: "en-US", children: transcript }));
    expect(out).not.toContain("Play the recording");
    expect(out).toContain("00:05");
  });

  it("puts the player under its own heading, with captions in the interview language and the download", () => {
    const out = html(h(RecordingReview, { recording, lang: "de-DE", children: h(RecordingPlayer) }));
    expect(out).toMatch(/<h2 id="recording"[^>]*>Recording<\/h2>/);
    expect(out).toContain('aria-label="Interview recording"');
    expect(out).toContain('srcLang="de-DE"');
    expect(out).toContain("Download (MP4)");
  });

  it("gives a blind second rater sound and captions only, and no download", () => {
    const out = html(h(RecordingReview, { recording: { ...recording, audioOnly: true, downloadUrl: null }, lang: "en-US", children: h(RecordingPlayer) }));
    expect(out).toContain("Sound only, with captions.");
    expect(out).not.toContain("Download (MP4)");
  });
});

describe("an interview the browser could not record", () => {
  const none = { ...recording, playlistUrl: null, starts: [], totalS: 0 };

  it("says the browser could not record it, with no empty player and no download", () => {
    const out = html(h(RecordingReview, { recording: { ...none, unrecorded: true }, lang: "en-US", children: h(RecordingPlayer) }));
    expect(out).toContain("The candidate&#x27;s browser could not record this interview, so there is no video.");
    expect(out).not.toContain("<video");
    expect(out).not.toContain("Download (MP4)");
  });

  it("says the recording could not be saved when every piece was lost", () => {
    const out = html(h(RecordingReview, { recording: { ...none, missing: 2 }, lang: "en-US", children: h(RecordingPlayer) }));
    expect(out).toContain("The recording of this interview could not be saved.");
    expect(out).not.toContain("<video");
  });

  it("keeps the player while a piece is still being processed", () => {
    const out = html(h(RecordingReview, { recording: { ...none, pending: 1 }, lang: "en-US", children: h(RecordingPlayer) }));
    expect(out).toContain("<video");
    expect(out).toContain("still being saved or processed");
  });

  it("says when the browser stopped recording partway through", () => {
    const out = html(h(RecordingReview, { recording: { ...recording, unrecorded: true }, lang: "en-US", children: h(RecordingPlayer) }));
    expect(out).toContain("<video");
    expect(out).toContain("stopped recording partway through");
  });
});

describe("the job page's recording status", () => {
  it("has no switch: when ready it says every AI interview is recorded", () => {
    const out = html(h(RecordingStatus, { ready: true, missing: [] }));
    expect(out).toContain("Every AI interview is recorded");
    expect(out).not.toContain("<input");
    expect(out).not.toContain("<button");
  });

  it("when not ready, warns that interviews are not being recorded and names each fix", () => {
    const out = html(h(RecordingStatus, { ready: false, missing: [{ reason: "no recording storage is connected", settings: "R2_BUCKET" }] }));
    expect(out).toContain("Interviews are not being recorded");
    expect(out).toContain("no recording storage is connected");
    expect(out).toContain("R2_BUCKET");
  });
});
