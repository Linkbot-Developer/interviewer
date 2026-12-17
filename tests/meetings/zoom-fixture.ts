import { vi } from "vitest";
import type { TranscriptSource } from "@/lib/meetings/transcript-types";
import { json, stubFetch, vtt, type Call } from "./fetch-stub";

export const ACCOUNT = "acct-123";
export const CLIENT = "client-abc";
export const SECRET = "client-secret-SHH";
export const ORGANIZER = { organizerEmail: "recruiter@agency.example" };

export const API = "https://api.zoom.us";
export const TOKEN_URL = "https://zoom.us/oauth/token";
export const MEETING_ID = "81234567890";
export const REF = "812 3456 7890";
export const TRANSCRIPT_URL = `${API}/v2/meetings/${MEETING_ID}/transcript`;
export const RECORDINGS_URL = `${API}/v2/meetings/${MEETING_ID}/recordings`;
export const INSTANCES_URL = `${API}/v2/past_meetings/${MEETING_ID}/instances`;
export const PAST_MEETING_URL = (id: string) => `${API}/v2/past_meetings/${id}`;
export const AI_DOWNLOAD = "https://zoom.us/rec/meeting/transcript/download/AIC-DL-SECRET";
export const VTT_DOWNLOAD = "https://zoom.us/rec/download/VTT-DL-SECRET";
export const MP4_DOWNLOAD = "https://zoom.us/rec/download/MP4-DL";
export const M4A_DOWNLOAD = "https://zoom.us/rec/download/M4A-DL";
export const CHAT_DOWNLOAD = "https://zoom.us/rec/download/CHAT-DL";
export const CC_DOWNLOAD = "https://zoom.us/rec/download/CC-DL";

export const VTT = `WEBVTT

1
00:00:03.210 --> 00:00:06.480
Priya Raman: Hi Dewi, can you hear me okay?

2
00:00:07.000 --> 00:00:08.900
Dewi Lestari: Yes, loud and clear.
`;

export let calls: Call[] = [];
export let routes: Record<string, () => Response> = {};
let tokenCounter = 0;

export const at = <T,>(list: T[], index = 0): T => {
  const item = list[index];
  if (item === undefined) throw new Error(`expected an entry at index ${index}`);
  return item;
};

export const status = (code: number) => new Response(JSON.stringify({ code: 1, message: "ignored" }), { status: code });

function unexpected(url: string): never {
  throw new Error(`unexpected request: ${url}`);
}

/** Stubs fetch: `handler` answers first, then `routes`, then a fresh token per token request; any other URL throws. */
export function stubZoom(handler?: (url: string) => Response | undefined) {
  calls = stubFetch(
    ({ url }) =>
      handler?.(url) ??
      routes[url]?.() ??
      (url === TOKEN_URL
        ? json(200, { access_token: `token-SECRET-${++tokenCounter}`, token_type: "bearer", expires_in: 3599, scope: "x", api_url: API })
        : unexpected(url)),
  );
}

/** Sets the Zoom credentials and stubs fetch with no session listing and no meeting routes. */
export function resetZoom() {
  routes = { [INSTANCES_URL]: () => status(404) };
  tokenCounter = 0;
  vi.stubEnv("ZOOM_ACCOUNT_ID", ACCOUNT);
  vi.stubEnv("ZOOM_CLIENT_ID", CLIENT);
  vi.stubEnv("ZOOM_CLIENT_SECRET", SECRET);
  stubZoom();
}

export const meetingCalls = () => calls.filter((c) => c.url !== TOKEN_URL);
export const tokenCalls = () => calls.filter((c) => c.url === TOKEN_URL);
/** Meeting request URLs other than the session lookups under /past_meetings/. */
export const urls = () => meetingCalls().filter((c) => !c.url.includes("/past_meetings/")).map((c) => c.url);
export const lookupUrls = () => meetingCalls().filter((c) => c.url.includes("/past_meetings/")).map((c) => c.url);

export async function load(): Promise<TranscriptSource> {
  vi.resetModules();
  return (await import("@/lib/meetings/transcripts/zoom")).zoomTranscripts;
}

/** AI Companion answers with a ready transcript. */
export const aiReady = () => {
  routes[TRANSCRIPT_URL] = () => json(200, { meeting_id: "m", can_download: true, download_url: AI_DOWNLOAD, transcript_created_time: "2026-12-01T10:00:00Z" });
  routes[AI_DOWNLOAD] = () => vtt(VTT);
};

/** The AI Companion transcript at `transcriptUrl` is downloadable and holds VTT. */
export const aiReadyAt = (transcriptUrl: string) => {
  routes[transcriptUrl] = () => json(200, { can_download: true, download_url: AI_DOWNLOAD });
  routes[AI_DOWNLOAD] = () => vtt(VTT);
};

export const recordingFile = (file_type: string, extra: Record<string, unknown> = {}) => ({ file_type, status: "completed", ...extra });

/** AI Companion has none; the cloud recording lists a transcript among media files. */
export const recordingFallback = (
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

/** The cloud recording holds two transcript files, the one starting 30 minutes later listed first. */
export const twoTranscriptFiles = () => {
  const part2 = "https://zoom.us/rec/download/PART-2";
  recordingFallback([
    recordingFile("TRANSCRIPT", { download_url: part2, recording_start: "2026-12-01T10:30:00Z" }),
    recordingFile("TRANSCRIPT", { download_url: VTT_DOWNLOAD, recording_start: "2026-12-01T10:00:00Z" }),
  ]);
  routes[part2] = () => vtt("WEBVTT\n\n00:00:05.000 --> 00:00:06.000\nPriya Raman: After the break.\n");
};
