import { beforeEach, describe, expect, it, vi } from "vitest";
import { json, stubFetch, vtt } from "./fetch-stub";
import { transcriptFailure } from "./transcript-failure";
import {
  ACCOUNT,
  AI_DOWNLOAD,
  aiReady,
  at,
  CLIENT,
  load,
  M4A_DOWNLOAD,
  MEETING_ID,
  meetingCalls,
  MP4_DOWNLOAD,
  ORGANIZER,
  recordingFallback,
  recordingFile,
  RECORDINGS_URL,
  REF,
  resetZoom,
  routes,
  SECRET,
  status,
  TOKEN_URL,
  tokenCalls,
  TRANSCRIPT_URL,
  urls,
  VTT_DOWNLOAD,
} from "./zoom-fixture";

beforeEach(resetZoom);

describe("states and errors", () => {
  it("not_ready when AI Companion is still processing, without trying the recording", async () => {
    routes[TRANSCRIPT_URL] = () => json(200, { can_download: false, download_restriction_reason: "NOT_READY" });
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("not_ready");
    expect(err.message).toContain("Try again in a few minutes");
    expect(urls()).toEqual([TRANSCRIPT_URL]);
  });

  it("not_ready when the cloud-recording transcript is not completed yet", async () => {
    recordingFallback([recordingFile("TRANSCRIPT", { download_url: VTT_DOWNLOAD, status: "processing" })]);
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("not_ready");
    expect(err.message).toContain("Try again in a few minutes");
    expect(urls()).not.toContain(VTT_DOWNLOAD);
  });

  it("forbidden names the scope and the account setting for the AI Companion transcript", async () => {
    routes[TRANSCRIPT_URL] = () => status(403);
    routes[RECORDINGS_URL] = () => status(404);
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("forbidden");
    expect(err.status).toBe(403);
    expect(err.message).toContain("cloud_recording:read:meeting_transcript:admin");
    expect(err.message).toContain("AI Companion meeting summary");
    expect(err.message).toContain("keep transcripts");
    expect(err.message).not.toContain("list_recording_files");
  });

  it("forbidden names both scopes when neither source is permitted", async () => {
    routes[TRANSCRIPT_URL] = () => status(403);
    routes[RECORDINGS_URL] = () => status(403);
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("forbidden");
    expect(err.message).toContain("cloud_recording:read:meeting_transcript:admin");
    expect(err.message).toContain("cloud_recording:read:list_recording_files:admin");
  });

  it("forbidden when the transcript file itself may not be downloaded", async () => {
    aiReady();
    routes[AI_DOWNLOAD] = () => status(403);
    expect((await transcriptFailure((await load()).fetch(REF, ORGANIZER))).kind).toBe("forbidden");
  });

  it("not_found when Zoom has neither a transcript nor a recording", async () => {
    routes[TRANSCRIPT_URL] = () => status(404);
    routes[RECORDINGS_URL] = () => status(404);
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("not_found");
    expect(err.status).toBe(404);
  });

  it("not_found when the recording has media but no transcript file, and no media is downloaded", async () => {
    recordingFallback([recordingFile("MP4", { download_url: MP4_DOWNLOAD }), recordingFile("M4A", { download_url: M4A_DOWNLOAD })]);
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("not_found");
    expect(urls()).toEqual([TRANSCRIPT_URL, RECORDINGS_URL]);
  });

  it("not_found when the transcript has no spoken text", async () => {
    aiReady();
    routes[AI_DOWNLOAD] = () => vtt("WEBVTT\n");
    expect((await transcriptFailure((await load()).fetch(REF, ORGANIZER))).kind).toBe("not_found");
  });

  it("failed on a server error, a rate limit, or an unexpected body", async () => {
    const zoom = await load();
    routes[TRANSCRIPT_URL] = () => status(500);
    expect((await transcriptFailure(zoom.fetch(REF, ORGANIZER))).kind).toBe("failed");
    routes[TRANSCRIPT_URL] = () => status(429);
    expect((await transcriptFailure(zoom.fetch(REF, ORGANIZER))).kind).toBe("failed");
    routes[TRANSCRIPT_URL] = () => json(200, { unexpected: true });
    expect((await transcriptFailure(zoom.fetch(REF, ORGANIZER))).kind).toBe("failed");
  });

  it("failed when Zoom rejects the app credentials, and asks for no meeting data", async () => {
    routes[TOKEN_URL] = () => json(400, { reason: "Invalid client_id or client_secret", error: "invalid_client" });
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("failed");
    expect(err.message).toContain("credentials");
    expect(meetingCalls()).toHaveLength(0);
  });

  it("failed when the network is down, without echoing the URL", async () => {
    stubFetch(() => {
      throw new TypeError("fetch failed: https://zoom.us/secret-path");
    });
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("failed");
    expect(err.message).not.toContain("secret-path");
  });

  it("drops a rejected token (401) so the next import gets a new one", async () => {
    routes[TRANSCRIPT_URL] = () => status(401);
    const zoom = await load();
    expect((await transcriptFailure(zoom.fetch(REF, ORGANIZER))).kind).toBe("failed");
    aiReady();
    await zoom.fetch(REF, ORGANIZER);
    expect(tokenCalls()).toHaveLength(2);
    expect(at(meetingCalls(), meetingCalls().length - 1).headers.authorization).toBe("Bearer token-SECRET-2");
  });

  it("refuses a transcript link that is not on a Zoom host and sends no token there", async () => {
    routes[TRANSCRIPT_URL] = () => json(200, { can_download: true, download_url: "https://evil.example/steal" });
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("failed");
    expect(urls()).toEqual([TRANSCRIPT_URL]);
  });

  it("failed (not bad_ref) when the parser refuses an oversized transcript", async () => {
    aiReady();
    routes[AI_DOWNLOAD] = () => vtt(`WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nPriya Raman: ${"x".repeat(2_000_001)}\n`);
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("failed");
    expect(err.provider).toBe("zoom");
  });
});

describe("no secret or text leakage", () => {
  const scenarios: [string, () => void][] = [
    ["bad credentials", () => void (routes[TOKEN_URL] = () => json(401, { error: "invalid_client", reason: `bad ${SECRET}` }))],
    ["not ready", () => void (routes[TRANSCRIPT_URL] = () => json(200, { can_download: false, download_restriction_reason: "NOT_READY" }))],
    ["forbidden", () => void ((routes[TRANSCRIPT_URL] = () => status(403)), (routes[RECORDINGS_URL] = () => status(403)))],
    ["not found", () => void ((routes[TRANSCRIPT_URL] = () => status(404)), (routes[RECORDINGS_URL] = () => status(404)))],
    ["server error on download", () => (aiReady(), void (routes[AI_DOWNLOAD] = () => status(500)))],
    ["wrong host", () => void (routes[TRANSCRIPT_URL] = () => json(200, { can_download: true, download_url: "https://evil.example/TEXT-LEAK" }))],
    ["empty transcript", () => (aiReady(), void (routes[AI_DOWNLOAD] = () => vtt("WEBVTT\n")))],
    ["oversized transcript", () => (aiReady(), void (routes[AI_DOWNLOAD] = () => vtt(`WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nPriya Raman: ${"x".repeat(2_000_001)}\n`)))],
  ];

  it.each(scenarios)("errors for %s carry no token, secret, reference, link or transcript text", async (_name, arrange) => {
    arrange();
    const err = await transcriptFailure((await load()).fetch(`https://us02web.zoom.us/j/${MEETING_ID}?pwd=SECRETPASSCODE`, ORGANIZER));
    const shown = JSON.stringify({ message: err.message, name: err.name, kind: err.kind });
    for (const forbidden of [SECRET, CLIENT, ACCOUNT, "token-SECRET", "SECRETPASSCODE", MEETING_ID, "DL-SECRET", "evil.example", "Priya", "Dewi", "loud and clear", ORGANIZER.organizerEmail]) {
      expect(shown).not.toContain(forbidden);
    }
  });

  it("a rejected reference is not echoed back", async () => {
    const err = await transcriptFailure((await load()).fetch("https://evil.example/j/81234567890?pwd=SECRETPASSCODE", ORGANIZER));
    expect(err.message).not.toContain("evil.example");
    expect(err.message).not.toContain("SECRETPASSCODE");
  });
});
