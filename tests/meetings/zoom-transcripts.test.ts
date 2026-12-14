import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptError as TranscriptErrorClass, TranscriptSource } from "@/lib/meetings/transcript-types";

const ACCOUNT = "acct-123";
const CLIENT = "client-abc";
const SECRET = "client-secret-SHH";
const ORGANIZER = { organizerEmail: "recruiter@agency.example" };

const API = "https://api.zoom.us";
const TOKEN_URL = "https://zoom.us/oauth/token";
const MEETING_ID = "81234567890";
const REF = "812 3456 7890";
const TRANSCRIPT_URL = `${API}/v2/meetings/${MEETING_ID}/transcript`;
const RECORDINGS_URL = `${API}/v2/meetings/${MEETING_ID}/recordings`;
const INSTANCES_URL = `${API}/v2/past_meetings/${MEETING_ID}/instances`;
const PAST_MEETING_URL = (id: string) => `${API}/v2/past_meetings/${id}`;
const AI_DOWNLOAD = "https://zoom.us/rec/meeting/transcript/download/AIC-DL-SECRET";
const VTT_DOWNLOAD = "https://zoom.us/rec/download/VTT-DL-SECRET";
const MP4_DOWNLOAD = "https://zoom.us/rec/download/MP4-DL";
const M4A_DOWNLOAD = "https://zoom.us/rec/download/M4A-DL";
const CHAT_DOWNLOAD = "https://zoom.us/rec/download/CHAT-DL";
const CC_DOWNLOAD = "https://zoom.us/rec/download/CC-DL";

const VTT = `WEBVTT

1
00:00:03.210 --> 00:00:06.480
Priya Raman: Hi Dewi, can you hear me okay?

2
00:00:07.000 --> 00:00:08.900
Dewi Lestari: Yes, loud and clear.
`;

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
let calls: Call[];
let routes: Record<string, () => Response>;
let tokenCounter: number;

const at = <T,>(list: T[], index = 0): T => {
  const item = list[index];
  if (item === undefined) throw new Error(`expected an entry at index ${index}`);
  return item;
};

const json = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
const vtt = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/vtt" } });
const status = (code: number) => new Response(JSON.stringify({ code: 1, message: "ignored" }), { status: code });

function stubFetch(handler?: (url: string) => Response | undefined) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? "GET",
        headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>)),
        body: init.body ? init.body.toString() : "",
      });
      const custom = handler?.(url);
      if (custom) return custom;
      const route = routes[url];
      if (route) return route();
      if (url === TOKEN_URL) return json(200, { access_token: `token-SECRET-${++tokenCounter}`, token_type: "bearer", expires_in: 3599, scope: "x", api_url: API });
      throw new Error(`unexpected request: ${url}`);
    }),
  );
}

const meetingCalls = () => calls.filter((c) => c.url !== TOKEN_URL);
const tokenCalls = () => calls.filter((c) => c.url === TOKEN_URL);
/** Requests that read a session's transcript (the session lookups under /past_meetings/ are asserted separately). */
const urls = () => meetingCalls().filter((c) => !c.url.includes("/past_meetings/")).map((c) => c.url);
const lookupUrls = () => meetingCalls().filter((c) => c.url.includes("/past_meetings/")).map((c) => c.url);

/** A fresh module per test: the token cache and API base live in module state. */
async function load(): Promise<TranscriptSource> {
  vi.resetModules();
  return (await import("@/lib/meetings/transcripts/zoom")).zoomTranscripts;
}

async function failureOf(promise: Promise<unknown>): Promise<TranscriptErrorClass> {
  const { TranscriptError } = await import("@/lib/meetings/transcript-types");
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(TranscriptError);
    return e as TranscriptErrorClass;
  }
  throw new Error("expected a TranscriptError");
}

/** AI Companion answers with a ready transcript. */
const aiReady = () => {
  routes[TRANSCRIPT_URL] = () => json(200, { meeting_id: "m", can_download: true, download_url: AI_DOWNLOAD, transcript_created_time: "2026-12-01T10:00:00Z" });
  routes[AI_DOWNLOAD] = () => vtt(VTT);
};

const recordingFile = (file_type: string, extra: Record<string, unknown> = {}) => ({ file_type, status: "completed", ...extra });

/** AI Companion has none; the cloud recording lists a transcript among media files. */
const recordingFallback = (
  files: unknown[] = [
    recordingFile("MP4", { download_url: MP4_DOWNLOAD, recording_type: "shared_screen_with_speaker_view" }),
    recordingFile("M4A", { download_url: M4A_DOWNLOAD, recording_type: "audio_only" }),
    recordingFile("CHAT", { download_url: CHAT_DOWNLOAD }),
    recordingFile("CC", { download_url: CC_DOWNLOAD }),
    recordingFile("TRANSCRIPT", { download_url: VTT_DOWNLOAD, recording_type: "audio_transcript" }),
  ],
) => {
  routes[TRANSCRIPT_URL] = () => status(404);
  routes[RECORDINGS_URL] = () => json(200, { id: Number(MEETING_ID), recording_files: files });
  routes[VTT_DOWNLOAD] = () => vtt(VTT);
};

beforeEach(() => {
  calls = [];
  routes = {};
  routes[INSTANCES_URL] = () => status(404); // sessions cannot be listed unless a test says so
  tokenCounter = 0;
  vi.stubEnv("ZOOM_ACCOUNT_ID", ACCOUNT);
  vi.stubEnv("ZOOM_CLIENT_ID", CLIENT);
  vi.stubEnv("ZOOM_CLIENT_SECRET", SECRET);
  stubFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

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
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("not_configured");
    expect(err.provider).toBe("zoom");
    expect(calls).toHaveLength(0);
  });
});

describe("reference forms", () => {
  /** The first meeting request's URL for a ref; both sources answer 404 so only the request URLs matter. */
  async function firstRequestFor(ref: string): Promise<string> {
    stubFetch((url) => (url === TOKEN_URL ? undefined : status(404)));
    await failureOf((await load()).fetch(ref, ORGANIZER));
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
    stubFetch((url) => (url === TOKEN_URL ? undefined : status(404)));
    await failureOf((await load()).fetch("/ajXp112QmuoKj4854875==", ORGANIZER));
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
    const err = await failureOf((await load()).fetch(ref, ORGANIZER));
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
    expect(token.headers["Authorization"]).toBe(`Basic ${Buffer.from(`${CLIENT}:${SECRET}`).toString("base64")}`);
    expect(token.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(token.body);
    expect(form.get("grant_type")).toBe("account_credentials");
    expect(form.get("account_id")).toBe(ACCOUNT);

    expect(urls()).toEqual([TRANSCRIPT_URL, AI_DOWNLOAD]);
    for (const call of meetingCalls()) {
      expect(call.method).toBe("GET");
      expect(call.headers["Authorization"]).toBe("Bearer token-SECRET-1");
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
    routes[`${base}/v2/meetings/${MEETING_ID}/transcript`] = () => json(200, { can_download: true, download_url: AI_DOWNLOAD });
    routes[AI_DOWNLOAD] = () => vtt(VTT);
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
    expect(at(meetingCalls(), 2).headers["Authorization"]).toBe("Bearer token-SECRET-1");
  });

  it("asks for the file list with a plain GET: the endpoint has no paging", async () => {
    recordingFallback();
    await (await load()).fetch(REF, ORGANIZER);
    expect(urls()[1]).toBe(RECORDINGS_URL);
    expect(at(meetingCalls(), 1).method).toBe("GET");
  });

  it("joins several transcript files on one time line", async () => {
    const part2 = "https://zoom.us/rec/download/PART-2";
    recordingFallback([
      recordingFile("TRANSCRIPT", { download_url: part2, recording_start: "2026-12-01T10:30:00Z" }),
      recordingFile("TRANSCRIPT", { download_url: VTT_DOWNLOAD, recording_start: "2026-12-01T10:00:00Z" }),
    ]);
    routes[part2] = () => vtt("WEBVTT\n\n00:00:05.000 --> 00:00:06.000\nPriya Raman: After the break.\n");
    const { segments } = await (await load()).fetch(REF, ORGANIZER);
    expect(segments.map((s) => [s.text, s.startMs])).toEqual([
      ["Hi Dewi, can you hear me okay?", 3210],
      ["Yes, loud and clear.", 7000],
      ["After the break.", 30 * 60_000 + 5000],
    ]);
  });
});

describe("states and errors", () => {
  it("not_ready when AI Companion is still processing, without trying the recording", async () => {
    routes[TRANSCRIPT_URL] = () => json(200, { can_download: false, download_restriction_reason: "NOT_READY" });
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("not_ready");
    expect(err.message).toContain("Try again in a few minutes");
    expect(urls()).toEqual([TRANSCRIPT_URL]);
  });

  it("not_ready when the cloud-recording transcript is not completed yet", async () => {
    recordingFallback([recordingFile("TRANSCRIPT", { download_url: VTT_DOWNLOAD, status: "processing" })]);
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("not_ready");
    expect(err.message).toContain("Try again in a few minutes");
    expect(urls()).not.toContain(VTT_DOWNLOAD);
  });

  it("forbidden names the scope and the account setting for the AI Companion transcript", async () => {
    routes[TRANSCRIPT_URL] = () => status(403);
    routes[RECORDINGS_URL] = () => status(404);
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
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
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("forbidden");
    expect(err.message).toContain("cloud_recording:read:meeting_transcript:admin");
    expect(err.message).toContain("cloud_recording:read:list_recording_files:admin");
  });

  it("forbidden when the transcript file itself may not be downloaded", async () => {
    aiReady();
    routes[AI_DOWNLOAD] = () => status(403);
    expect((await failureOf((await load()).fetch(REF, ORGANIZER))).kind).toBe("forbidden");
  });

  it("not_found when Zoom has neither a transcript nor a recording", async () => {
    routes[TRANSCRIPT_URL] = () => status(404);
    routes[RECORDINGS_URL] = () => status(404);
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("not_found");
    expect(err.status).toBe(404);
  });

  it("not_found when the recording has media but no transcript file, and no media is downloaded", async () => {
    recordingFallback([recordingFile("MP4", { download_url: MP4_DOWNLOAD }), recordingFile("M4A", { download_url: M4A_DOWNLOAD })]);
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("not_found");
    expect(urls()).toEqual([TRANSCRIPT_URL, RECORDINGS_URL]);
  });

  it("not_found when the transcript has no spoken text", async () => {
    aiReady();
    routes[AI_DOWNLOAD] = () => vtt("WEBVTT\n");
    expect((await failureOf((await load()).fetch(REF, ORGANIZER))).kind).toBe("not_found");
  });

  it("failed on a server error, a rate limit, or an unexpected body", async () => {
    const zoom = await load();
    routes[TRANSCRIPT_URL] = () => status(500);
    expect((await failureOf(zoom.fetch(REF, ORGANIZER))).kind).toBe("failed");
    routes[TRANSCRIPT_URL] = () => status(429);
    expect((await failureOf(zoom.fetch(REF, ORGANIZER))).kind).toBe("failed");
    routes[TRANSCRIPT_URL] = () => json(200, { unexpected: true });
    expect((await failureOf(zoom.fetch(REF, ORGANIZER))).kind).toBe("failed");
  });

  it("failed when Zoom rejects the app credentials, and asks for no meeting data", async () => {
    routes[TOKEN_URL] = () => json(400, { reason: "Invalid client_id or client_secret", error: "invalid_client" });
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("failed");
    expect(err.message).toContain("credentials");
    expect(meetingCalls()).toHaveLength(0);
  });

  it("failed when the network is down, without echoing the URL", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed: https://zoom.us/secret-path"))));
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("failed");
    expect(err.message).not.toContain("secret-path");
  });

  it("drops a rejected token (401) so the next import gets a new one", async () => {
    routes[TRANSCRIPT_URL] = () => status(401);
    const zoom = await load();
    expect((await failureOf(zoom.fetch(REF, ORGANIZER))).kind).toBe("failed");
    aiReady();
    await zoom.fetch(REF, ORGANIZER);
    expect(tokenCalls()).toHaveLength(2);
    expect(at(meetingCalls(), meetingCalls().length - 1).headers["Authorization"]).toBe("Bearer token-SECRET-2");
  });

  it("refuses a transcript link that is not on a Zoom host and sends no token there", async () => {
    routes[TRANSCRIPT_URL] = () => json(200, { can_download: true, download_url: "https://evil.example/steal" });
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("failed");
    expect(urls()).toEqual([TRANSCRIPT_URL]);
  });

  it("failed (not bad_ref) when the parser refuses an oversized transcript", async () => {
    aiReady();
    routes[AI_DOWNLOAD] = () => vtt(`WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nPriya Raman: ${"x".repeat(2_000_001)}\n`);
    const err = await failureOf((await load()).fetch(REF, ORGANIZER));
    expect(err.kind).toBe("failed");
    expect(err.provider).toBe("zoom");
  });
});

describe("result shape", () => {
  it("returns segments, startedAt and no note for a UUID ref whose session start Zoom reports", async () => {
    const uuid = "uaFkQyFCSwya8iNYtkAw3A==";
    const path = "uaFkQyFCSwya8iNYtkAw3A%3D%3D";
    routes[`${API}/v2/meetings/${path}/transcript`] = () => json(200, { can_download: true, download_url: AI_DOWNLOAD });
    routes[AI_DOWNLOAD] = () => vtt(VTT);
    routes[PAST_MEETING_URL(path)] = () => json(200, { start_time: "2026-12-01T10:00:00Z" });
    const result = await (await load()).fetch(uuid, ORGANIZER);
    expect(result.segments).toHaveLength(2);
    expect(result.startedAt).toEqual(new Date("2026-12-01T10:00:00Z"));
    expect(result.note).toBeUndefined();
    expect(lookupUrls()).toEqual([PAST_MEETING_URL(path)]);
  });

  it("startedAt is null, not an error, when Zoom will not say when the session started", async () => {
    const path = "uaFkQyFCSwya8iNYtkAw3A%3D%3D";
    routes[`${API}/v2/meetings/${path}/transcript`] = () => json(200, { can_download: true, download_url: AI_DOWNLOAD });
    routes[AI_DOWNLOAD] = () => vtt(VTT);
    routes[PAST_MEETING_URL(path)] = () => status(401);
    const result = await (await load()).fetch("uaFkQyFCSwya8iNYtkAw3A==", ORGANIZER);
    expect(result.startedAt).toBeNull();
    expect(result.segments).toHaveLength(2);
  });

  it("takes startedAt from the cloud recording's meeting start_time", async () => {
    recordingFallback();
    routes[RECORDINGS_URL] = () => json(200, { start_time: "2026-12-02T03:00:00Z", recording_files: [recordingFile("TRANSCRIPT", { download_url: VTT_DOWNLOAD })] });
    const result = await (await load()).fetch(REF, ORGANIZER);
    expect(result.startedAt).toEqual(new Date("2026-12-02T03:00:00Z"));
    expect(lookupUrls()).toEqual([INSTANCES_URL]);
  });

  it("falls back to the earliest recording start, and notes that several transcript files were joined", async () => {
    const part2 = "https://zoom.us/rec/download/PART-2";
    recordingFallback([
      recordingFile("TRANSCRIPT", { download_url: part2, recording_start: "2026-12-01T10:30:00Z" }),
      recordingFile("TRANSCRIPT", { download_url: VTT_DOWNLOAD, recording_start: "2026-12-01T10:00:00Z" }),
    ]);
    routes[part2] = () => vtt("WEBVTT\n\n00:00:05.000 --> 00:00:06.000\nPriya Raman: After the break.\n");
    const result = await (await load()).fetch(REF, ORGANIZER);
    expect(result.startedAt).toEqual(new Date("2026-12-01T10:00:00Z"));
    expect(result.note).toContain("2 transcript files");
  });
});

describe("numeric ID that is a recurring or personal room", () => {
  const NEAR = new Date("2026-12-10T02:00:00Z");
  const sessions = [
    { uuid: "AAAAAAAAAAAAAAAAAAAAAA==", start_time: "2026-12-03T02:00:00Z", occurrence_id: "1" },
    { uuid: "BBBBBBBBBBBBBBBBBBBBBB==", start_time: "2026-12-10T02:20:00Z", occurrence_id: "2" },
    { uuid: "CCCCCCCCCCCCCCCCCCCCCC==", start_time: "2026-12-12T09:00:00Z", occurrence_id: "3" },
  ];
  const transcriptFor = (uuid: string) => `${API}/v2/meetings/${encodeURIComponent(uuid)}/transcript`;

  function listed(list: unknown[] = sessions) {
    routes[INSTANCES_URL] = () => json(200, { meetings: list });
    for (const s of sessions) {
      routes[transcriptFor(s.uuid)] = () => json(200, { can_download: true, download_url: AI_DOWNLOAD });
    }
    routes[AI_DOWNLOAD] = () => vtt(VTT);
  }

  it("lists the ended sessions with a plain GET and the existing bearer token", async () => {
    listed();
    await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    const lookup = at(meetingCalls());
    expect(lookup.url).toBe(INSTANCES_URL);
    expect(lookup.method).toBe("GET");
    expect(lookup.headers["Authorization"]).toBe("Bearer token-SECRET-1");
  });

  it("reads the session that started closest to near, by its UUID, and reports its start", async () => {
    listed();
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    expect(urls()).toEqual([transcriptFor("BBBBBBBBBBBBBBBBBBBBBB=="), AI_DOWNLOAD]);
    expect(result.startedAt).toEqual(new Date("2026-12-10T02:20:00Z"));
    expect(result.note).toBe("3 sessions of this meeting ID; imported the one that started nearest the planned time.");
    expect(lookupUrls()).toEqual([INSTANCES_URL]);
  });

  it("is closest in either direction: a session just before near beats one far after", async () => {
    listed();
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: new Date("2026-12-03T05:00:00Z") });
    expect(result.startedAt).toEqual(new Date("2026-12-03T02:00:00Z"));
    expect(urls()[0]).toBe(transcriptFor("AAAAAAAAAAAAAAAAAAAAAA=="));
  });

  it("takes the newest session when there is no near, whatever order Zoom lists them in", async () => {
    listed([sessions[2], sessions[0], sessions[1]]);
    const result = await (await load()).fetch(REF, ORGANIZER);
    expect(result.startedAt).toEqual(new Date("2026-12-12T09:00:00Z"));
    expect(urls()[0]).toBe(transcriptFor("CCCCCCCCCCCCCCCCCCCCCC=="));
    expect(result.note).toBe("3 sessions of this meeting ID; imported the one that started most recently.");
  });

  it.each([[null], [new Date("not a date")]])("treats %s as no near", async (near) => {
    listed();
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near });
    expect(result.startedAt).toEqual(new Date("2026-12-12T09:00:00Z"));
  });

  it("prefers the newer session when two are equally close", async () => {
    listed();
    // The exact midpoint between the first two sessions; the third is much farther away.
    const midpoint = new Date((Date.parse("2026-12-03T02:00:00Z") + Date.parse("2026-12-10T02:20:00Z")) / 2);
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: midpoint });
    expect(result.startedAt).toEqual(new Date("2026-12-10T02:20:00Z"));
  });

  it("makes no note for a single session, and still reports its start", async () => {
    listed([sessions[1]]);
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    expect(result.note).toBeUndefined();
    expect(result.startedAt).toEqual(new Date("2026-12-10T02:20:00Z"));
  });

  it("double-encodes a session UUID that starts with a slash", async () => {
    const uuid = "/ajXp112QmuoKj4854875==";
    routes[INSTANCES_URL] = () => json(200, { meetings: [{ uuid, start_time: "2026-12-10T02:00:00Z" }] });
    routes[`${API}/v2/meetings/%252FajXp112QmuoKj4854875%253D%253D/transcript`] = () => json(200, { can_download: true, download_url: AI_DOWNLOAD });
    routes[AI_DOWNLOAD] = () => vtt(VTT);
    await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    expect(urls()[0]).toBe(`${API}/v2/meetings/%252FajXp112QmuoKj4854875%253D%253D/transcript`);
  });

  it("uses the chosen session for the recording fallback too", async () => {
    listed();
    const bPath = encodeURIComponent("BBBBBBBBBBBBBBBBBBBBBB==");
    routes[transcriptFor("BBBBBBBBBBBBBBBBBBBBBB==")] = () => status(404);
    routes[`${API}/v2/meetings/${bPath}/recordings`] = () => json(200, { recording_files: [recordingFile("TRANSCRIPT", { download_url: VTT_DOWNLOAD })] });
    routes[VTT_DOWNLOAD] = () => vtt(VTT);
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    expect(urls()).toEqual([transcriptFor("BBBBBBBBBBBBBBBBBBBBBB=="), `${API}/v2/meetings/${bPath}/recordings`, VTT_DOWNLOAD]);
    expect(result.startedAt).toEqual(new Date("2026-12-10T02:20:00Z"));
  });

  it.each([401, 403, 404])("falls back to Zoom's latest session, with a note to paste the UUID, when listing answers %i", async (code) => {
    aiReady();
    routes[INSTANCES_URL] = () => status(code);
    routes[PAST_MEETING_URL(MEETING_ID)] = () => json(200, { start_time: "2026-12-09T01:00:00Z" });
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    expect(urls()[0]).toBe(TRANSCRIPT_URL);
    expect(result.note).toContain("paste the meeting UUID");
    // the session's own start comes from the past-meeting details instead
    expect(result.startedAt).toEqual(new Date("2026-12-09T01:00:00Z"));
    expect(lookupUrls()).toEqual([INSTANCES_URL, PAST_MEETING_URL(MEETING_ID)]);
  });

  it("failed (not silently the wrong interview) when listing hits a rate limit or server error", async () => {
    for (const code of [429, 500]) {
      routes[INSTANCES_URL] = () => status(code);
      const err = await failureOf((await load()).fetch(REF, { ...ORGANIZER, near: NEAR }));
      expect(err.kind).toBe("failed");
      expect(urls()).toEqual([]);
    }
  });

  it("does not list sessions for a UUID ref", async () => {
    const path = "uaFkQyFCSwya8iNYtkAw3A%3D%3D";
    routes[`${API}/v2/meetings/${path}/transcript`] = () => json(200, { can_download: true, download_url: AI_DOWNLOAD });
    routes[AI_DOWNLOAD] = () => vtt(VTT);
    await (await load()).fetch("uaFkQyFCSwya8iNYtkAw3A==", { ...ORGANIZER, near: NEAR });
    expect(urls()[0]).toBe(`${API}/v2/meetings/${path}/transcript`);
    expect(lookupUrls()).not.toContain(INSTANCES_URL);
  });

  it("the note carries no ids, names or transcript text", async () => {
    listed();
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    for (const forbidden of [MEETING_ID, "BBBB", "Priya", "Dewi", "loud and clear", "token-SECRET", ORGANIZER.organizerEmail]) {
      expect(result.note).not.toContain(forbidden);
    }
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
    const err = await failureOf((await load()).fetch(`https://us02web.zoom.us/j/${MEETING_ID}?pwd=SECRETPASSCODE`, ORGANIZER));
    const shown = JSON.stringify({ message: err.message, name: err.name, kind: err.kind });
    for (const forbidden of [SECRET, CLIENT, ACCOUNT, "token-SECRET", "SECRETPASSCODE", MEETING_ID, "DL-SECRET", "evil.example", "Priya", "Dewi", "loud and clear", ORGANIZER.organizerEmail]) {
      expect(shown).not.toContain(forbidden);
    }
  });

  it("a rejected reference is not echoed back", async () => {
    const err = await failureOf((await load()).fetch("https://evil.example/j/81234567890?pwd=SECRETPASSCODE", ORGANIZER));
    expect(err.message).not.toContain("evil.example");
    expect(err.message).not.toContain("SECRETPASSCODE");
  });
});
