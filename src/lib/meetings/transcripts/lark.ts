// Transcript of a human-run Lark meeting, read from Lark Minutes as text. Text only: this file never
// requests a recording, audio or video file, and never calls any endpoint that returns one.
//
// Chain (tenant_access_token, same app as the calendar adapter):
//   Minutes link  -> minute token from the URL path
//   meeting ID    -> GET vc/v1/meetings/:meeting_id/recording -> minute token from recording.url (a link, not a file)
//   then          -> GET minutes/v1/minutes/:minute_token/transcript?...&file_format=srt -> parseSrt
//
// Errors are TranscriptErrors with fixed sentences: never tokens, secrets, transcript text, names or the ref.

import { callProvider } from "../http";
import { accessToken, apiBase, larkCalendar } from "../lark";
import { CalendarError } from "../types";
import { TranscriptError, type TranscriptErrorKind, type TranscriptResult, type TranscriptSegment, type TranscriptSource } from "../transcript-types";
import { parseSrt } from "./parse";

// Minutes tokens are exactly 24 characters (minutes-v1 pages).
const MINUTE_TOKEN = /^[A-Za-z0-9_-]{24}$/;
// Meeting IDs are 19 digits in the docs' examples; meeting numbers (what people read out) are 9.
const MEETING_ID = /^\d{15,}$/;
const MEETING_NUMBER = /^\d{3}[\s-]?\d{3}[\s-]?\d{3}$/;
const LARK_HOST = /(^|\.)(larksuite\.com|feishu\.cn)$/i;

const NOT_READY = "Lark is still producing the transcript. Try again in a few minutes.";
const NO_RECORDING = "The meeting has no cloud recording, so Lark made no Minutes.";
const UNREACHABLE = "Could not reach Lark. Try again in a few minutes.";

const fail = (message: string, kind: TranscriptErrorKind, status?: number) => new TranscriptError(message, kind, "lark", status);

type Ref = { kind: "minutes"; token: string } | { kind: "meeting"; id: string };

/** Minute token from a Minutes link such as https://x.larksuite.com/minutes/<token> (also with a doubled slash). */
function minuteTokenFromLink(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !LARK_HOST.test(url.hostname)) return null;
  const [first, token] = url.pathname.split("/").filter(Boolean);
  return first === "minutes" && token && MINUTE_TOKEN.test(token) ? token : null;
}

function parseRef(raw: string): Ref {
  const ref = raw.trim();
  const token = minuteTokenFromLink(ref);
  if (token) return { kind: "minutes", token };
  if (MEETING_ID.test(ref)) return { kind: "meeting", id: ref };
  if (MEETING_NUMBER.test(ref)) {
    // vc/v1/meetings/list_by_no exists, but it needs a time window and can match several meetings that reused
    // the number; guessing wrong would import another candidate's transcript.
    throw fail("That looks like a 9-digit meeting number. Lark cannot find the Minutes from the number alone, so paste the Minutes link (it contains /minutes/) instead.", "bad_ref");
  }
  throw fail("Paste the Lark Minutes link (it contains /minutes/) or the long meeting ID.", "bad_ref");
}

async function bearer(): Promise<string> {
  try {
    return await accessToken();
  } catch (e) {
    if (e instanceof CalendarError && e.status !== undefined) throw fail("Lark could not sign in with the app credentials.", "failed", e.status);
    throw fail(UNREACHABLE, "failed");
  }
}

/** The Lark error code in a JSON body, if there is one. */
const codeOf = (json: unknown): number | undefined => {
  const code = (json as { code?: unknown } | null | undefined)?.code;
  return typeof code === "number" ? code : undefined;
};

async function get(path: string, query: Record<string, string> | null, token: string): Promise<Response> {
  const url = `${apiBase()}${path}${query ? `?${new URLSearchParams(query)}` : ""}`;
  try {
    return await callProvider("lark", url, { headers: { Authorization: `Bearer ${token}` } });
  } catch {
    throw fail(UNREACHABLE, "failed");
  }
}

const readJson = (res: Response): Promise<unknown> => res.json().catch(() => undefined);

const rateLimited = (status: number) => status === 429;

// https://open.larksuite.com/document/server-docs/vc-v1/meeting-recording/get.md
// GET /open-apis/vc/v1/meetings/:meeting_id/recording (scope vc:record:readonly; a tenant token reads tenant-wide recordings)
// -> data.recording.url = "https://www.larksuite.com//minutes/<minute_token>". Errors: 121004 data not exist,
// 122002 meeting not exist, 121005 no permission, 124002 record processing.
function recordingError(status: number, code: number | undefined): TranscriptError {
  if (code === 124002) return fail("Lark is still processing the recording. Try again in a few minutes.", "not_ready", status);
  if (code === 122002) return fail("Lark has no meeting with that ID.", "not_found", status);
  if (code === 121004 || (status === 404 && code === undefined)) return fail(NO_RECORDING, "not_found", status);
  if (code === 121003) return fail("Lark did not accept that meeting ID.", "bad_ref", status);
  if (code === 121005 || status === 403) {
    return fail("Lark refused access to the meeting recording. Give the Lark app the permission \"Get meeting recording information\" (vc:record:readonly).", "forbidden", status);
  }
  return fail(rateLimited(status) ? "Lark is limiting requests right now. Try again in a minute." : "Lark could not look up the meeting's Minutes.", "failed", status);
}

async function minuteTokenForMeeting(meetingId: string, token: string): Promise<string> {
  const res = await get(`/open-apis/vc/v1/meetings/${encodeURIComponent(meetingId)}/recording`, null, token);
  const json = await readJson(res);
  const code = codeOf(json);
  if (!res.ok || code !== 0) throw recordingError(res.status, code);
  const url = (json as { data?: { recording?: { url?: unknown } } }).data?.recording?.url;
  const minute = typeof url === "string" ? minuteTokenFromLink(url) : null;
  if (!minute) throw fail(NO_RECORDING, "not_found", res.status);
  return minute;
}

// https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/minutes-v1/minute-transcript/get.md
// GET /open-apis/minutes/v1/minutes/:minute_token/transcript?need_speaker=true&need_timestamp=true&file_format=srt
// (scope minutes:minute:download or minutes:minutes.transcript:export; 5 requests/s). HTTP 200 is a file; the whole
// transcript is one file, so there is no paging. Errors: 2091001 bad param, 2091002 not found, 2091003 not ready,
// 2091004 deleted, 2091005 permission denied (also: check the Minutes' own export permission).
function transcriptError(status: number, code: number | undefined): TranscriptError {
  if (code === 2091003) return fail(NOT_READY, "not_ready", status);
  if (code === 2091002 || (status === 404 && code === undefined)) return fail("Lark has no Minutes for that link.", "not_found", status);
  if (code === 2091004) return fail("That Minutes recording was deleted in Lark.", "not_found", status);
  if (code === 2091001) return fail("Lark did not accept that Minutes link.", "bad_ref", status);
  if (code === 2091005 || status === 403) {
    return fail(
      "Lark refused to export this transcript. Give the Lark app the permission \"Export Minutes transcript\" (minutes:minutes.transcript:export) and check that the Minutes' own permission settings allow export.",
      "forbidden",
      status,
    );
  }
  return fail(rateLimited(status) ? "Lark is limiting requests right now. Try again in a minute." : "Lark could not export the transcript.", "failed", status);
}

async function downloadSrt(minuteToken: string, token: string): Promise<string> {
  const res = await get(`/open-apis/minutes/v1/minutes/${encodeURIComponent(minuteToken)}/transcript`, { need_speaker: "true", need_timestamp: "true", file_format: "srt" }, token);
  // Success is a file. A JSON body means Lark sent an error envelope instead.
  if (!res.ok || (res.headers.get("content-type") ?? "").includes("application/json")) {
    throw transcriptError(res.status, codeOf(await readJson(res)));
  }
  return res.text();
}

// https://open.larksuite.com/document/server-docs/vc-v1/meeting/get.md
// GET /open-apis/vc/v1/meetings/:meeting_id (scope vc:meeting:readonly; only the app's own meetings of the last 90 days)
// -> data.meeting.start_time = unix seconds as a string. Only used to tell the recruiter which session this is, so
// any failure (missing scope, older than 90 days, network) leaves the start unknown instead of blocking the import.
async function meetingStart(meetingId: string, token: string): Promise<Date | null> {
  try {
    const res = await get(`/open-apis/vc/v1/meetings/${encodeURIComponent(meetingId)}`, null, token);
    const json = await readJson(res);
    if (!res.ok || codeOf(json) !== 0) return null;
    const seconds = Number((json as { data?: { meeting?: { start_time?: unknown } } }).data?.meeting?.start_time);
    return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null;
  } catch {
    return null;
  }
}

export const larkTranscripts: TranscriptSource = {
  provider: "lark",
  label: "Lark Meetings (Minutes)",
  refHint: "Minutes link or meeting ID",

  missing: () => larkCalendar.missing(),

  // Lark's tenant token reads any meeting of the tenant, so the organizer's email is not needed here. A Minutes
  // link and a meeting ID each name exactly one session (a meeting ID is unique per session), so there is never
  // more than one to choose from and `near` has nothing to decide. A Minutes link carries no documented start
  // time, so startedAt is null for it; a meeting ID gets the meeting's start time.
  async fetch(ref): Promise<TranscriptResult> {
    const absent = larkCalendar.missing();
    if (absent.length) throw fail(`Lark is not set up: ${absent.join(" and ")} must be set.`, "not_configured");
    const parsed = parseRef(ref);

    const token = await bearer();
    const minuteToken = parsed.kind === "minutes" ? parsed.token : await minuteTokenForMeeting(parsed.id, token);
    const srt = await downloadSrt(minuteToken, token);

    let segments: TranscriptSegment[];
    try {
      segments = parseSrt(srt);
    } catch (e) {
      // parseSrt's own messages are fixed sentences (too large, too many segments), safe to pass on.
      throw fail(e instanceof TranscriptError ? e.message : "Lark's transcript file could not be read.", "failed");
    }
    if (segments.length === 0) throw fail("Lark's transcript has no speech in it.", "failed");
    const ordered = segments
      .map((segment, index) => ({ segment, index }))
      .sort((a, b) => a.segment.startMs - b.segment.startMs || a.index - b.index)
      .map(({ segment }) => segment);
    return { segments: ordered, startedAt: parsed.kind === "meeting" ? await meetingStart(parsed.id, token) : null };
  },
};
