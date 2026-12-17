// Transcript of an interview a recruiter ran in Microsoft Teams, read as WebVTT text through Microsoft Graph (app-only).

import { readJson, safeCode } from "../http";
import { graph, graphUrl, microsoftCalendar } from "../microsoft";
import { CalendarError } from "../types";
import {
  TranscriptError,
  type TranscriptErrorKind,
  type TranscriptResult,
  type TranscriptSegment,
  type TranscriptSource,
} from "../transcript-types";
import { parseVtt } from "./parse";

const PROVIDER = "microsoft" as const;
const MAX_PAGES = 10;
const UNATTRIBUTED = "application/vnd.microsoft.graph.transcript+text";

const FORBIDDEN =
  "Microsoft Teams refused access. An admin must grant the app the OnlineMeetings.Read.All and OnlineMeetingTranscript.Read.All " +
  "application permissions and an application access policy (New-CsApplicationAccessPolicy, then Grant-CsApplicationAccessPolicy) " +
  "for the recruiter's account. Policy changes can take up to 30 minutes.";
const TRANSCRIPTS_OFF =
  'Transcript access through Microsoft Graph is turned off for this organization. A Teams admin must turn on "Graph API access to transcripts".';
const NOT_READY = "The transcript is not available yet. Please try again in a few minutes.";
const UNEXPECTED = "Microsoft Teams answered in an unexpected format.";

type Step = "lookup" | "list" | "content";

const fail = (message: string, kind: TranscriptErrorKind, status?: number) => new TranscriptError(message, kind, PROVIDER, status);

/** The trimmed Teams meeting link as pasted from the invitation; anything else is a bad_ref error. */
function parseJoinUrl(ref: string): string {
  const bad = () => fail("Paste the Teams meeting link from the invitation.", "bad_ref");
  const s = ref.trim();
  if (!s || /\s/.test(s)) throw bad();
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw bad();
  }
  const okHost = u.protocol === "https:" && u.hostname === "teams.microsoft.com" && !u.username && !u.password && !u.port;
  if (!okHost || !/^\/(l\/meetup-join|meet)\/[^/]+/.test(u.pathname)) throw bad();
  return s;
}

async function get(path: string, headers?: Record<string, string>): Promise<Response> {
  try {
    return await graph(path, "GET", undefined, headers);
  } catch (e) {
    if (e instanceof CalendarError) throw fail(e.message, "failed", e.status);
    throw e;
  }
}

/** Graph's `error.innerError.code`, when it is a short code. */
async function innerCode(res: Response): Promise<string | undefined> {
  return safeCode(((await readJson(res)) as { error?: { innerError?: { code?: unknown } } } | null)?.error?.innerError?.code);
}

function refusal(status: number, inner: string | undefined, step: Step): TranscriptError {
  if (status === 401 || status === 403) {
    return fail(inner === "GraphAccessToTranscriptsDisabled" ? TRANSCRIPTS_OFF : FORBIDDEN, "forbidden", status);
  }
  if (status === 404) {
    return step === "content"
      ? fail(NOT_READY, "not_ready", status)
      : fail("Microsoft Teams could not find that meeting or the recruiter's account.", "not_found", status);
  }
  if (status === 400 && step === "lookup") return fail("Microsoft Teams did not accept that meeting link.", "bad_ref", status);
  if (status === 429 || status >= 500) return fail("Microsoft Teams is busy or unavailable. Try again in a moment.", "failed", status);
  return fail("Microsoft Teams could not complete the request.", "failed", status);
}

async function refuse(res: Response, step: Step): Promise<TranscriptError> {
  return refusal(res.status, res.status === 401 || res.status === 403 ? await innerCode(res) : undefined, step);
}

/** A Graph collection: `value` and, when there is another page, `@odata.nextLink`. */
function collection(body: unknown): { items: unknown[]; next?: string } {
  const value = (body as { value?: unknown } | null)?.value;
  if (!Array.isArray(value)) throw fail(UNEXPECTED, "failed");
  const next = (body as { "@odata.nextLink"?: unknown })["@odata.nextLink"];
  return { items: value, next: typeof next === "string" ? next : undefined };
}

/** The Graph path of a nextLink; a link to any other host is refused. */
function pathOf(nextLink: string): string {
  const prefix = graphUrl("");
  if (!nextLink.startsWith(`${prefix}/`)) throw fail(UNEXPECTED, "failed");
  return nextLink.slice(prefix.length);
}

interface Listed {
  id: string;
  /** When transcription started; null when absent or unreadable. */
  created: number | null;
}

/** The transcript that started closest to `near`, else the newest; one with no start ranks below any that has one. */
function choose(list: Listed[], near: Date | null | undefined): Listed | undefined {
  const target = near && Number.isFinite(near.getTime()) ? near.getTime() : null;
  const time = (t: Listed) => t.created ?? -Infinity;
  const rank = (t: Listed) => (t.created === null || target === null ? time(t) : -Math.abs(t.created - target));
  return list.reduce<Listed | undefined>((best, t) => {
    if (!best) return t;
    const [a, b] = [rank(t), rank(best)];
    return a > b || (a === b && time(t) > time(best)) ? t : best;
  }, undefined);
}

const idOf = (item: unknown): string | undefined => {
  const id = (item as { id?: unknown } | null)?.id;
  return typeof id === "string" && id ? id : undefined;
};

/** Every transcript of the meeting, following @odata.nextLink for at most MAX_PAGES pages. */
async function listTranscripts(transcriptsPath: string): Promise<Listed[]> {
  let path = transcriptsPath;
  const transcripts: Listed[] = [];
  for (let page = 0; path && page < MAX_PAGES; page++) {
    const res = await get(path);
    if (!res.ok) throw await refuse(res, "list");
    const { items, next } = collection(await readJson(res));
    for (const item of items) {
      const id = idOf(item);
      const created = Date.parse(String((item as { createdDateTime?: unknown }).createdDateTime));
      if (id) transcripts.push({ id, created: Number.isNaN(created) ? null : created });
    }
    path = next ? pathOf(next) : "";
  }
  if (path) throw fail("Microsoft Teams returned too many transcript pages.", "failed");
  return transcripts;
}

/** The transcript content response, without speaker names when the tenant disallows speaker attribution. */
async function transcriptContent(contentPath: string): Promise<Response> {
  let res = await get(contentPath, { Accept: "text/vtt" });
  if (res.status === 403) {
    const inner = await innerCode(res);
    if (inner !== "SpeakerAttributionNotAllowed") throw refusal(403, inner, "content");
    res = await get(contentPath, { Accept: UNATTRIBUTED });
  }
  if (!res.ok) throw await refuse(res, "content");
  return res;
}

export const microsoftTranscripts: TranscriptSource = {
  provider: PROVIDER,
  label: "Microsoft Teams",
  refHint: "Teams meeting link",
  missing: () => microsoftCalendar.missing(),

  async fetch(ref, { organizerEmail, near }): Promise<TranscriptResult> {
    const absent = microsoftCalendar.missing();
    if (absent.length) throw fail(`Microsoft Teams is not configured: set ${absent.join(", ")}.`, "not_configured");
    const joinUrl = parseJoinUrl(ref);
    const organizer = organizerEmail.trim();
    if (!organizer) throw fail("The recruiter's email is needed to look up the meeting.", "failed");
    const user = `/users/${encodeURIComponent(organizer)}`;

    const lookup = await get(`${user}/onlineMeetings?$filter=JoinWebUrl%20eq%20'${encodeURIComponent(joinUrl.replace(/'/g, "''"))}'`);
    if (!lookup.ok) throw await refuse(lookup, "lookup");
    const meetingId = idOf(collection(await readJson(lookup)).items[0]);
    if (!meetingId) throw fail("No Teams meeting with that link was found for this recruiter.", "not_found");

    const transcriptsPath = `${user}/onlineMeetings/${encodeURIComponent(meetingId)}/transcripts`;
    const transcripts = await listTranscripts(transcriptsPath);
    const chosen = choose(transcripts, near);
    if (!chosen) {
      throw fail("No transcript: transcription was not started in this meeting. If it just ended, try again in a few minutes.", "not_found");
    }

    const content = await transcriptContent(`${transcriptsPath}/${encodeURIComponent(chosen.id)}/content`);
    let segments: TranscriptSegment[];
    try {
      segments = parseVtt(await content.text());
    } catch {
      throw fail("The transcript could not be read.", "failed");
    }
    if (!segments.length) throw fail(NOT_READY, "not_ready");
    const picked = near && Number.isFinite(near.getTime()) ? "the one nearest the planned time" : "the newest";
    return {
      segments: [...segments].sort((a, b) => a.startMs - b.startMs),
      startedAt: chosen.created === null ? null : new Date(chosen.created),
      ...(transcripts.length > 1 && { note: `${transcripts.length} transcripts in this meeting; imported ${picked}.` }),
    };
  },
};
