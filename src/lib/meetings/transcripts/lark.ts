// Transcript of a human-run Lark meeting, read as SRT text from Lark Minutes given a Minutes link or a meeting ID.

import { callProvider } from "../http";
import { larkCalendar } from "../lark";
import { accessToken, apiBase } from "../lark-api";
import { CalendarError } from "../types";
import { TranscriptError, type TranscriptErrorKind, type TranscriptResult, type TranscriptSegment, type TranscriptSource } from "../transcript-types";
import { parseSrt } from "./parse";

const MINUTE_TOKEN = /^[A-Za-z0-9_-]{24}$/;
const MEETING_ID = /^\d{15,}$/;
const MEETING_NUMBER = /^\d{3}[\s-]?\d{3}[\s-]?\d{3}$/;
const LARK_HOST = /(^|\.)(larksuite\.com|feishu\.cn)$/i;

const NOT_READY = "Lark is still producing the transcript. Try again in a few minutes.";
const NO_RECORDING = "The meeting has no cloud recording, so Lark made no Minutes.";
const UNREACHABLE = "Could not reach Lark. Try again in a few minutes.";
const RATE_LIMITED = "Lark is limiting requests right now. Try again in a minute.";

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

function recordingError(status: number, code: number | undefined): TranscriptError {
  if (code === 124002) return fail("Lark is still processing the recording. Try again in a few minutes.", "not_ready", status);
  if (code === 122002) return fail("Lark has no meeting with that ID.", "not_found", status);
  if (code === 121004 || (status === 404 && code === undefined)) return fail(NO_RECORDING, "not_found", status);
  if (code === 121003) return fail("Lark did not accept that meeting ID.", "bad_ref", status);
  if (code === 121005 || status === 403) {
    return fail("Lark refused access to the meeting recording. Give the Lark app the permission \"Get meeting recording information\" (vc:record:readonly).", "forbidden", status);
  }
  return fail(status === 429 ? RATE_LIMITED : "Lark could not look up the meeting's Minutes.", "failed", status);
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
  return fail(status === 429 ? RATE_LIMITED : "Lark could not export the transcript.", "failed", status);
}

async function downloadSrt(minuteToken: string, token: string): Promise<string> {
  const res = await get(`/open-apis/minutes/v1/minutes/${encodeURIComponent(minuteToken)}/transcript`, { need_speaker: "true", need_timestamp: "true", file_format: "srt" }, token);
  if (!res.ok || (res.headers.get("content-type") ?? "").includes("application/json")) {
    throw transcriptError(res.status, codeOf(await readJson(res)));
  }
  return res.text();
}

/** When the meeting started, or null on any failure. */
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
      throw fail(e instanceof TranscriptError ? e.message : "Lark's transcript file could not be read.", "failed");
    }
    if (segments.length === 0) throw fail("Lark's transcript has no speech in it.", "failed");
    return { segments: [...segments].sort((a, b) => a.startMs - b.startMs), startedAt: parsed.kind === "meeting" ? await meetingStart(parsed.id, token) : null };
  },
};
