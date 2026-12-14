import { z } from "zod";
import { tokenCache } from "@/lib/meetings/http";
import { TranscriptError, type TranscriptErrorKind, type TranscriptResult, type TranscriptSegment, type TranscriptSource } from "@/lib/meetings/transcript-types";
import { parseVtt } from "./parse";

// Zoom transcript import through a Server-to-Server OAuth app. Text only: the only
// files ever downloaded are transcripts, never audio, video or any other recording file.
// Chain: AI Companion meeting transcript first; if Zoom has none, the TRANSCRIPT (VTT)
// file of the cloud recording's file list.
// A numeric ID can be a recurring or personal room with many sessions: the ended sessions are
// listed and the one that started closest to the planned time (else the newest) is read by its UUID.

const ENV_ACCOUNT = "ZOOM_ACCOUNT_ID";
const ENV_CLIENT = "ZOOM_CLIENT_ID";
const ENV_SECRET = "ZOOM_CLIENT_SECRET";

// https://developers.zoom.us/docs/internal-apps/s2s-oauth.md (POST https://zoom.us/oauth/token, Basic auth, grant_type=account_credentials)
const TOKEN_URL = "https://zoom.us/oauth/token";
const DEFAULT_API_BASE = "https://api.zoom.us";
const TIMEOUT_MS = 15_000;

const SCOPE_AI_TRANSCRIPT = "cloud_recording:read:meeting_transcript:admin";
const SCOPE_RECORDING_FILES = "cloud_recording:read:list_recording_files:admin";

const PASTE_UUID_NOTE = "Zoom could not list the sessions of this meeting ID, so it gave the latest one. For a recurring or personal room, paste the meeting UUID instead.";

const NOT_READY_MESSAGE = "Zoom is still preparing this transcript. Try again in a few minutes.";

const has = (name: string) => Boolean(process.env[name]?.trim());

const fail = (message: string, kind: TranscriptErrorKind, status?: number) => new TranscriptError(message, kind, "zoom", status);

// Messages never carry the reference, ids, tokens, response bodies or transcript text.
const badRef = () => fail("That is not a Zoom meeting link, meeting ID or meeting UUID.", "bad_ref");

/** Zoom's own hosts (and Zoom for Government). Bearer tokens are only ever sent to these. */
const isZoomHost = (host: string) => /(^|\.)(zoom\.us|zoomgov\.com)$/i.test(host);

// ---- reference parsing -------------------------------------------------------------

// Meeting IDs can exceed 10 digits (https://developers.zoom.us/docs/api/meetings/, "meetingId" of PATCH /live_meetings/{meetingId}/rtms_app/status).
// The 9..13 bound is ours, to reject junk early.
const MEETING_ID = /^\d{9,13}$/;
// Base64 of a 16-byte id, e.g. "uaFkQyFCSwya8iNYtkAw3A==" or "/ajXp112QmuoKj4854875==".
const MEETING_UUID = /^[A-Za-z0-9+/_-]{20,24}={0,2}$/;

function idFromJoinUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw badRef();
  }
  // Only the meeting ID is read. The ?pwd= passcode is never used, sent or stored.
  const id = /^\/j\/(\d+)\/?$/.exec(url.pathname)?.[1];
  if (url.protocol !== "https:" || !isZoomHost(url.hostname) || !id || !MEETING_ID.test(id)) throw badRef();
  return id;
}

type ParsedRef = { numericId: string } | { uuid: string };

function parseRef(ref: string): ParsedRef {
  const text = ref.trim();
  if (/^https?:\/\//i.test(text)) return { numericId: idFromJoinUrl(text) };
  if (/^[\d\s-]+$/.test(text)) {
    const digits = text.replace(/[\s-]/g, "");
    if (!MEETING_ID.test(digits)) throw badRef();
    return { numericId: digits };
  }
  if (!MEETING_UUID.test(text)) throw badRef();
  return { uuid: text };
}

/**
 * The `{meetingId}` path segment for a UUID.
 * https://developers.zoom.us/docs/api/meetings/ (Get a meeting transcript, "meetingId"):
 * a UUID that starts with "/" or contains "//" must be double encoded.
 */
function encodeUuid(uuid: string): string {
  const encoded = encodeURIComponent(uuid);
  return uuid.startsWith("/") || uuid.includes("//") ? encodeURIComponent(encoded) : encoded;
}

// ---- token -------------------------------------------------------------------------

const tokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive().optional(),
  // The cluster base URL to call (https://developers.zoom.us/docs/internal-apps/s2s-oauth.md).
  api_url: z.string().optional(),
});

const cache = tokenCache();
let apiBase = DEFAULT_API_BASE;

function credentials() {
  if (!has(ENV_ACCOUNT) || !has(ENV_CLIENT) || !has(ENV_SECRET)) throw fail("Zoom is not configured.", "not_configured");
  return { account: process.env[ENV_ACCOUNT]!.trim(), client: process.env[ENV_CLIENT]!.trim(), secret: process.env[ENV_SECRET]!.trim() };
}

/** fetch with a timeout; a network failure becomes a TranscriptError without the URL. */
async function call(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw fail(timedOut ? "Zoom did not answer in time." : "Could not reach Zoom.", "failed");
  }
}

async function requestToken(): Promise<{ token: string; expiresInSec: number }> {
  const { account, client, secret } = credentials();
  const res = await call(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${client}:${secret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ grant_type: "account_credentials", account_id: account }).toString(),
  });
  if (!res.ok) {
    throw fail("Zoom did not accept the app credentials. Check the account ID, client ID and client secret.", "failed", res.status);
  }
  const parsed = tokenResponse.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw fail("Zoom returned an unexpected token response.", "failed");
  const { access_token, expires_in, api_url } = parsed.data;
  if (api_url) {
    try {
      const url = new URL(api_url);
      if (url.protocol === "https:" && isZoomHost(url.hostname)) apiBase = url.origin;
    } catch {
      // keep the previous base
    }
  }
  return { token: access_token, expiresInSec: expires_in ?? 3600 };
}

/** GET with the bearer token. A function target is given the API base, which is only known once a token was issued. */
async function authorized(target: string | ((apiBase: string) => string)): Promise<Response> {
  const token = await cache.get(requestToken);
  const res = await call(typeof target === "string" ? target : target(apiBase), { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) cache.clear();
  return res;
}

/** Statuses every step treats the same way. 403 and 404 are handled by the callers. */
function unexpected(res: Response): TranscriptError {
  if (res.status === 401) return fail("Zoom rejected the access token. The Zoom app may be missing a scope or may have been deactivated.", "failed", 401);
  if (res.status === 429) return fail("Zoom is limiting requests right now. Try again shortly.", "failed", 429);
  return fail("Zoom could not return the transcript.", "failed", res.status);
}

// ---- download ----------------------------------------------------------------------

/** Downloads one transcript file (a URL taken from a transcript entry, never a media file) and parses it as VTT. */
async function downloadTranscript(downloadUrl: string, offsetMs = 0): Promise<TranscriptSegment[]> {
  let url: URL;
  try {
    url = new URL(downloadUrl);
  } catch {
    throw fail("Zoom returned an unexpected transcript link.", "failed");
  }
  if (url.protocol !== "https:" || !isZoomHost(url.hostname)) throw fail("Zoom returned an unexpected transcript link.", "failed");

  // https://developers.zoom.us/docs/api/meetings/ (Get a meeting transcript and Get meeting recordings, "download_url"):
  // send the OAuth access token as a Bearer token; the URL may redirect.
  const res = await authorized(url.toString());
  if (res.status === 403) throw fail("Zoom did not allow downloading the transcript file.", "forbidden", 403);
  if (res.status === 404) throw fail("Zoom no longer has this transcript file.", "not_found", 404);
  if (!res.ok) throw unexpected(res);
  const text = await res.text();
  let segments: TranscriptSegment[];
  try {
    segments = parseVtt(text);
  } catch (e) {
    // The parser's size limits (its messages carry no transcript text). Not a problem with the pasted reference.
    throw e instanceof TranscriptError ? fail(e.message, "failed") : fail("The Zoom transcript could not be read.", "failed");
  }
  return segments.map((s) => ({ ...s, startMs: s.startMs + offsetMs, endMs: s.endMs === undefined ? undefined : s.endMs + offsetMs }));
}

// ---- the two sources ---------------------------------------------------------------

/** A source that Zoom has nothing usable in: `denied` names the missing permission, otherwise it is simply absent. */
type Unavailable = { denied?: string };
type Found = { segments: TranscriptSegment[]; startedAt: Date | null; note?: string };
type Outcome = Found | Unavailable;

const aiTranscript = z.object({
  can_download: z.boolean(),
  download_url: z.string().nullish(),
  download_restriction_reason: z.string().nullish(),
});

// https://developers.zoom.us/docs/api/meetings/ (Get a meeting transcript):
// GET /meetings/{meetingId}/transcript, granular scope cloud_recording:read:meeting_transcript:admin.
// 200 {can_download, download_url, download_restriction_reason: DELETED_OR_TRASHED | UNSUPPORTED | NO_TRANSCRIPT_DATA | NOT_READY}; 403 no permission; 404 code 3322 no transcript.
async function viaAiCompanion(meetingId: string): Promise<Outcome> {
  const res = await authorized((base) => `${base}/v2/meetings/${meetingId}/transcript`);
  if (res.status === 403) {
    return { denied: `the Zoom app needs the scope ${SCOPE_AI_TRANSCRIPT}, and the Zoom account needs AI Companion meeting summary switched on with hosts allowed to keep transcripts` };
  }
  if (res.status === 404) return {};
  if (!res.ok) throw unexpected(res);

  const parsed = aiTranscript.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw fail("Zoom returned an unexpected transcript response.", "failed");
  const { can_download, download_url, download_restriction_reason } = parsed.data;
  if (can_download) {
    if (!download_url) throw fail("Zoom returned an unexpected transcript response.", "failed");
    // The response has no session start (only when the transcript was created), so startedAt is filled in by the caller.
    return { segments: await downloadTranscript(download_url), startedAt: null };
  }
  if (download_restriction_reason === "NOT_READY") throw fail(NOT_READY_MESSAGE, "not_ready");
  return {};
}

const recordingList = z.object({
  start_time: z.string().optional(),
  recording_files: z
    .array(z.object({ file_type: z.string().optional(), status: z.string().optional(), download_url: z.string().optional(), recording_start: z.string().optional() }))
    .optional(),
});

// https://developers.zoom.us/docs/api/meetings/ (Get meeting recordings):
// GET /meetings/{meetingId}/recordings, granular scope cloud_recording:read:list_recording_files:admin. Not paginated.
// file_type "TRANSCRIPT" is "a transcription file of the recording in VTT format"; every other file type (MP4, M4A, CHAT, CC, ...) is ignored.
// "start_time" is "the time when the meeting started". 404 code 3301 means there is no recording; 403 no permission.
async function viaRecordingFiles(meetingId: string): Promise<Outcome> {
  const res = await authorized((base) => `${base}/v2/meetings/${meetingId}/recordings`);
  if (res.status === 403) return { denied: `the Zoom app needs the scope ${SCOPE_RECORDING_FILES}` };
  if (res.status === 404) return {};
  if (!res.ok) throw unexpected(res);

  const parsed = recordingList.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw fail("Zoom returned an unexpected recording response.", "failed");
  const files = (parsed.data.recording_files ?? []).filter((f) => f.file_type === "TRANSCRIPT");
  if (files.length === 0) return {};
  // The docs list only "completed" as a file status; anything else is taken as still processing.
  if (files.some((f) => (f.status !== undefined && f.status !== "completed") || !f.download_url)) throw fail(NOT_READY_MESSAGE, "not_ready");

  // One meeting can hold several recordings (recording stopped and started again): each
  // VTT starts at 0, so shift it by when its recording began, relative to the first one.
  const startOf = (f: { recording_start?: string }) => {
    const t = f.recording_start ? Date.parse(f.recording_start) : NaN;
    return Number.isNaN(t) ? 0 : t;
  };
  const ordered = [...files].sort((a, b) => startOf(a) - startOf(b));
  const first = startOf(ordered[0]!);
  const segments: TranscriptSegment[] = [];
  for (const file of ordered) {
    const offset = first > 0 && startOf(file) > 0 ? startOf(file) - first : 0;
    segments.push(...(await downloadTranscript(file.download_url!, offset)));
  }
  const startedAt = toDate(parsed.data.start_time) ?? (first > 0 ? new Date(first) : null);
  return {
    segments,
    startedAt,
    note: ordered.length > 1 ? `${ordered.length} transcript files in this meeting were joined in time order.` : undefined,
  };
}

// ---- which session --------------------------------------------------------------------

const toDate = (value?: string): Date | null => {
  const t = value ? Date.parse(value) : NaN;
  return Number.isNaN(t) ? null : new Date(t);
};

type Session = { uuid: string; start: Date | null };

const instanceList = z.object({ meetings: z.array(z.object({ uuid: z.string().min(1), start_time: z.string().optional() })).optional() });

// https://developers.zoom.us/docs/api/meetings/ (List past meeting instances):
// GET /past_meetings/{meetingId}/instances, numeric meeting ID only, granular scope meeting:read:list_past_instances:admin.
// Returns ended instances {uuid, start_time, occurrence_id}; the from/to query only narrows the range and there is no paging.
// 401, 404 (code 3001) and 403 are taken as "cannot list" (the app lacks the scope, or the meeting is unknown): null.
async function listSessions(numericId: string): Promise<Session[] | null> {
  const res = await authorized((base) => `${base}/v2/past_meetings/${numericId}/instances`);
  if (res.status === 401 || res.status === 403 || res.status === 404) return null;
  if (!res.ok) throw unexpected(res);
  const parsed = instanceList.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw fail("Zoom returned an unexpected session list.", "failed");
  return (parsed.data.meetings ?? []).map((m) => ({ uuid: m.uuid, start: toDate(m.start_time) }));
}

/** The session that started closest to `near`, else the newest. Sessions without a start time only win when none has one. */
function pickSession(sessions: Session[], near: Date | null): Session {
  const dated = sessions.filter((s): s is Session & { start: Date } => s.start !== null);
  if (dated.length === 0) return sessions[0]!;
  const distance = (s: { start: Date }) => (near ? Math.abs(s.start.getTime() - near.getTime()) : -s.start.getTime());
  return dated.reduce((best, s) => {
    const [a, b] = [distance(s), distance(best)];
    return a < b || (a === b && s.start > best.start) ? s : best;
  });
}

const pastMeeting = z.object({ start_time: z.string().optional() });

// https://developers.zoom.us/docs/api/meetings/ (Get past meeting details):
// GET /past_meetings/{meetingId} (ID or UUID), granular scope meeting:read:past_meeting:admin, response has start_time.
// Best effort: when the app lacks the scope or Zoom does not answer, the start is simply unknown (null).
async function sessionStart(pathId: string): Promise<Date | null> {
  try {
    const res = await authorized((base) => `${base}/v2/past_meetings/${pathId}`);
    if (!res.ok) return null;
    return toDate(pastMeeting.safeParse(await res.json()).data?.start_time);
  } catch {
    return null;
  }
}

// ---- source ------------------------------------------------------------------------

export const zoomTranscripts: TranscriptSource = {
  provider: "zoom",
  label: "Zoom",
  refHint: "Zoom meeting link or ID",

  missing() {
    return [ENV_ACCOUNT, ENV_CLIENT, ENV_SECRET].filter((name) => !has(name));
  },

  async fetch(ref, opts): Promise<TranscriptResult> {
    credentials();
    const parsed = parseRef(ref);
    const near = opts.near && !Number.isNaN(opts.near.getTime()) ? opts.near : null;
    const notes: string[] = [];

    let meetingId: string;
    let startedAt: Date | null = null;
    if ("uuid" in parsed) {
      meetingId = encodeUuid(parsed.uuid);
    } else {
      const sessions = await listSessions(parsed.numericId);
      if (sessions && sessions.length > 0) {
        const chosen = pickSession(sessions, near);
        meetingId = encodeUuid(chosen.uuid);
        startedAt = chosen.start;
        if (sessions.length > 1) {
          notes.push(`${sessions.length} sessions of this meeting ID; imported the one that started ${near ? "nearest the planned time" : "most recently"}.`);
        }
      } else {
        // A numeric ID alone means "the latest session" to Zoom.
        meetingId = parsed.numericId;
        notes.push(PASTE_UUID_NOTE);
      }
    }

    const outcomes: Unavailable[] = [];
    for (const source of [viaAiCompanion, viaRecordingFiles]) {
      const outcome = await source(meetingId);
      if ("segments" in outcome) {
        if (outcome.segments.length === 0) throw fail("The Zoom transcript has no spoken text.", "not_found");
        if (outcome.note) notes.push(outcome.note);
        return {
          segments: outcome.segments.sort((a, b) => a.startMs - b.startMs),
          startedAt: startedAt ?? outcome.startedAt ?? (await sessionStart(meetingId)),
          note: notes.length > 0 ? notes.join(" ") : undefined,
        };
      }
      outcomes.push(outcome);
    }

    const denied = outcomes.flatMap((o) => (o.denied ? [o.denied] : []));
    if (denied.length > 0) throw fail(`Zoom did not allow reading this transcript: ${denied.join("; and ")}.`, "forbidden", 403);
    throw fail(
      "Zoom has no transcript for this meeting. If it only just ended, try again in a few minutes; otherwise AI Companion meeting summary or cloud-recording audio transcript was not switched on.",
      "not_found",
      404,
    );
  },
};
