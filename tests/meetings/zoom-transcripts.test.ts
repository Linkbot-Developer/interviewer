import { beforeEach, describe, expect, it, vi } from "vitest";
import { json, vtt } from "./fetch-stub";
import { transcriptFailure } from "./transcript-failure";
import {
  ACCOUNT,
  AI_DOWNLOAD,
  aiReady,
  aiReadyAt,
  API,
  at,
  calls,
  CC_DOWNLOAD,
  CHAT_DOWNLOAD,
  CLIENT,
  load,
  M4A_DOWNLOAD,
  MEETING_ID,
  meetingCalls,
  MP4_DOWNLOAD,
  ORGANIZER,
  recordingFallback,
  RECORDINGS_URL,
  REF,
  resetZoom,
  routes,
  SECRET,
  status,
  stubZoom,
  TOKEN_URL,
  tokenCalls,
  TRANSCRIPT_URL,
  twoTranscriptFiles,
  urls,
  VTT_DOWNLOAD,
} from "./zoom-fixture";

beforeEach(resetZoom);

describe("zoomTranscripts identity", () => {
  it("is labelled for the recruiter", async () => {
    const zoom = await load();
    expect(zoom.provider).toBe("zoom");
    expect(zoom.label).toBe("Zoom");
    expect(zoom.refHint).toBe("Zoom meeting link or ID");
  });
});

describe("missing", () => {
  it("is empty when all three variables are set", async () => {
    expect((await load()).missing()).toEqual([]);
  });

  it("lists exactly the unset or blank variables, by name", async () => {
    vi.stubEnv("ZOOM_CLIENT_SECRET", "");
    expect((await load()).missing()).toEqual(["ZOOM_CLIENT_SECRET"]);
    vi.stubEnv("ZOOM_ACCOUNT_ID", "   ");
    expect((await load()).missing()).toEqual(["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_SECRET"]);
    vi.stubEnv("ZOOM_CLIENT_ID", "");
    expect((await load()).missing()).toEqual(["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET"]);
  });

  it("fetch fails with not_configured and makes no request", async () => {
    vi.stubEnv("ZOOM_ACCOUNT_ID", "");
    const err = await transcriptFailure((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("not_configured");
    expect(err.provider).toBe("zoom");
    expect(calls).toHaveLength(0);
  });
});

describe("reference forms", () => {
  /** Fetches `ref` while every meeting request answers 404, so only the request URLs matter. */
  async function fetchWithNothingFound(ref: string) {
    stubZoom((url) => (url === TOKEN_URL ? undefined : status(404)));
    await transcriptFailure((await load()).fetch(ref, ORGANIZER));
  }

  async function firstRequestFor(ref: string): Promise<string> {
    await fetchWithNothingFound(ref);
    return at(meetingCalls().filter((c) => c.url.endsWith("/transcript"))).url;
  }

  it.each(["812 3456 7890", "812-3456-7890", "  81234567890 ", "https://us02web.zoom.us/j/81234567890?pwd=SECRETPASSCODE", "https://zoom.us/j/81234567890", "https://agency.zoom.us/j/81234567890/?pwd=abc#frag"])(
    "reads meeting ID 81234567890 from %j",
    async (ref) => {
      expect(await firstRequestFor(ref)).toBe(`${API}/v2/meetings/81234567890/transcript`);
    },
  );

  it("sends a plain UUID encoded once", async () => {
    expect(await firstRequestFor("uaFkQyFCSwya8iNYtkAw3A==")).toBe(`${API}/v2/meetings/uaFkQyFCSwya8iNYtkAw3A%3D%3D/transcript`);
  });

  it("double-encodes a UUID that starts with a slash", async () => {
    expect(await firstRequestFor("/ajXp112QmuoKj4854875==")).toBe(`${API}/v2/meetings/%252FajXp112QmuoKj4854875%253D%253D/transcript`);
  });

  it("double-encodes a UUID that contains a double slash", async () => {
    expect(await firstRequestFor("ajXp112Qmuo//j4854875==")).toBe(`${API}/v2/meetings/ajXp112Qmuo%252F%252Fj4854875%253D%253D/transcript`);
  });

  it("uses the same UUID for the recording file list", async () => {
    await fetchWithNothingFound("/ajXp112QmuoKj4854875==");
    expect(urls()).toEqual([`${API}/v2/meetings/%252FajXp112QmuoKj4854875%253D%253D/transcript`, `${API}/v2/meetings/%252FajXp112QmuoKj4854875%253D%253D/recordings`]);
  });

  it("never sends or stores the join link's passcode", async () => {
    await firstRequestFor("https://us02web.zoom.us/j/81234567890?pwd=SECRETPASSCODE");
    expect(JSON.stringify(calls)).not.toContain("SECRETPASSCODE");
  });

  it.each([
    "",
    "   ",
    "hello",
    "12345",
    "1234567890123456",
    "https://evil.example/j/81234567890",
    "https://zoom.us.evil.example/j/81234567890",
    "https://notzoom.us/j/81234567890",
    "http://zoom.us/j/81234567890",
    "https://zoom.us/my/someone",
    "https://zoom.us/j/abc",
    "https://zoom.us/j/12345",
    "ftp://zoom.us/j/81234567890",
    "https://",
    "javascript:alert(1)",
    "../../users/me",
  ])("rejects %j as bad_ref without any request", async (ref) => {
    const err = await transcriptFailure((await load()).fetch(ref, ORGANIZER));
    expect(err.kind).toBe("bad_ref");
    expect(calls).toHaveLength(0);
  });
});

describe("AI Companion transcript (first choice)", () => {
  it("authenticates with Server-to-Server OAuth, then reads and downloads the transcript", async () => {
    aiReady();
    const { segments } = await (await load()).fetch(REF, ORGANIZER);

    const token = at(tokenCalls());
    expect(token.method).toBe("POST");
    expect(token.headers.authorization).toBe(`Basic ${Buffer.from(`${CLIENT}:${SECRET}`).toString("base64")}`);
    expect(token.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(token.body);
    expect(form.get("grant_type")).toBe("account_credentials");
    expect(form.get("account_id")).toBe(ACCOUNT);

    expect(urls()).toEqual([TRANSCRIPT_URL, AI_DOWNLOAD]);
    for (const call of meetingCalls()) {
      expect(call.method).toBe("GET");
      expect(call.headers.authorization).toBe("Bearer token-SECRET-1");
    }

    expect(segments).toEqual([
      { speaker: "Priya Raman", startMs: 3210, endMs: 6480, text: "Hi Dewi, can you hear me okay?" },
      { speaker: "Dewi Lestari", startMs: 7000, endMs: 8900, text: "Yes, loud and clear." },
    ]);
  });

  it("reuses the token for a second import", async () => {
    aiReady();
    const zoom = await load();
    await zoom.fetch(REF, ORGANIZER);
    await zoom.fetch(REF, ORGANIZER);
    expect(tokenCalls()).toHaveLength(1);
  });

  it("calls the API base the token response names", async () => {
    const base = "https://api.zoomgov.com";
    routes[TOKEN_URL] = () => json(200, { access_token: "t", expires_in: 3599, api_url: base });
    routes[`${base}/v2/past_meetings/${MEETING_ID}/instances`] = () => status(404);
    aiReadyAt(`${base}/v2/meetings/${MEETING_ID}/transcript`);
    await (await load()).fetch(REF, ORGANIZER);
    expect(urls()[0]).toBe(`${base}/v2/meetings/${MEETING_ID}/transcript`);
  });

  it("ignores an API base that is not a Zoom host", async () => {
    routes[TOKEN_URL] = () => json(200, { access_token: "t", expires_in: 3599, api_url: "https://evil.example" });
    aiReady();
    await (await load()).fetch(REF, ORGANIZER);
    expect(urls()[0]).toBe(TRANSCRIPT_URL);
  });

  it("returns segments oldest first", async () => {
    aiReady();
    routes[AI_DOWNLOAD] = () =>
      vtt("WEBVTT\n\n00:00:20.000 --> 00:00:22.000\nDewi Lestari: Last.\n\n00:00:01.000 --> 00:00:02.000\nPriya Raman: First.\n\n00:00:10.000 --> 00:00:12.000\nDewi Lestari: Middle.\n");
    const { segments } = await (await load()).fetch(REF, ORGANIZER);
    expect(segments.map((s) => s.text)).toEqual(["First.", "Middle.", "Last."]);
  });

  it("does not use the recording file list when the transcript is available", async () => {
    aiReady();
    await (await load()).fetch(REF, ORGANIZER);
    expect(urls()).not.toContain(RECORDINGS_URL);
  });
});

describe("cloud-recording transcript (fallback)", () => {
  it.each([
    ["the transcript does not exist (404)", () => (routes[TRANSCRIPT_URL] = () => status(404))],
    ["the transcript cannot be downloaded (NO_TRANSCRIPT_DATA)", () => (routes[TRANSCRIPT_URL] = () => json(200, { can_download: false, download_restriction_reason: "NO_TRANSCRIPT_DATA" }))],
    ["the transcript was deleted (DELETED_OR_TRASHED)", () => (routes[TRANSCRIPT_URL] = () => json(200, { can_download: false, download_restriction_reason: "DELETED_OR_TRASHED" }))],
    ["the app may not read AI Companion transcripts (403)", () => (routes[TRANSCRIPT_URL] = () => status(403))],
  ])("is used when %s", async (_why, arrange) => {
    recordingFallback();
    arrange();
    const { segments } = await (await load()).fetch(REF, ORGANIZER);
    expect(urls()).toEqual([TRANSCRIPT_URL, RECORDINGS_URL, VTT_DOWNLOAD]);
    expect(segments).toHaveLength(2);
    expect(at(segments).speaker).toBe("Priya Raman");
  });

  it("downloads only the TRANSCRIPT file, never audio, video, chat or captions", async () => {
    recordingFallback();
    await (await load()).fetch(REF, ORGANIZER);
    const requested = urls();
    for (const media of [MP4_DOWNLOAD, M4A_DOWNLOAD, CHAT_DOWNLOAD, CC_DOWNLOAD]) expect(requested).not.toContain(media);
    expect(requested).toContain(VTT_DOWNLOAD);
    expect(at(meetingCalls(), 2).headers.authorization).toBe("Bearer token-SECRET-1");
  });

  it("asks for the file list with a plain GET: the endpoint has no paging", async () => {
    recordingFallback();
    await (await load()).fetch(REF, ORGANIZER);
    expect(urls()[1]).toBe(RECORDINGS_URL);
    expect(at(meetingCalls(), 1).method).toBe("GET");
  });

  it("joins several transcript files on one time line", async () => {
    twoTranscriptFiles();
    const { segments } = await (await load()).fetch(REF, ORGANIZER);
    expect(segments.map((s) => [s.text, s.startMs])).toEqual([
      ["Hi Dewi, can you hear me okay?", 3210],
      ["Yes, loud and clear.", 7000],
      ["After the break.", 30 * 60_000 + 5000],
    ]);
  });
});
