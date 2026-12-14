import { z } from "zod";
import { googleCall, googleCalendar } from "../google";
import { CalendarError } from "../types";
import { TranscriptError, type TranscriptErrorKind, type TranscriptResult, type TranscriptSegment, type TranscriptSource } from "../transcript-types";

// Transcript of a Google Meet interview, read from the Meet REST API as structured entries (text only:
// no recording, audio, video or Drive file is requested). Same service account and domain-wide delegation
// as the calendar adapter, impersonating the recruiter who organized or attended the meeting.

const PROVIDER = "google";
const API = "https://meet.googleapis.com/v2";
// https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords/list (and the transcripts, entries and
// participants list methods): each accepts meetings.space.created or meetings.space.readonly; we ask for the read-only one.
const SCOPE = "https://www.googleapis.com/auth/meetings.space.readonly";

// Upper bound on pages followed per list (documented maximum page sizes: 100 transcripts and entries, 250 participants).
const MAX_PAGES = 100;

// https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces: meetingCode format [a-z]+-[a-z]+-[a-z]+, e.g. abc-mnop-xyz.
const MEETING_CODE = /^[a-z]+-[a-z]+-[a-z]+$/;

const fail = (kind: TranscriptErrorKind, message: string, status?: number) => new TranscriptError(message, kind, PROVIDER, status);

const badRef = () => fail("bad_ref", "Paste a Meet link such as https://meet.google.com/abc-mnop-xyz, or the meeting code abc-mnop-xyz.");

const forbidden = (status?: number) =>
  fail(
    "forbidden",
    "Google Meet did not allow Interviewer to read this meeting's transcript. The recruiter must be the meeting organizer or a participant, " +
      "the Workspace admin must grant domain-wide delegation for the meetings.space.readonly scope, and the Google Meet REST API must be enabled for the project.",
    status,
  );

/** Meeting code from a Meet link (https://meet.google.com/abc-mnop-xyz, query allowed) or the bare code; lower-cased. */
export function parseMeetingCode(ref: string): string {
  const input = ref.trim();
  let candidate = input;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw badRef();
    }
    const [first, ...rest] = url.pathname.split("/").filter(Boolean);
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "meet.google.com" || !first || rest.length > 0) throw badRef();
    candidate = first;
  }
  candidate = candidate.toLowerCase();
  if (!MEETING_CODE.test(candidate) || candidate.length > 128) throw badRef();
  return candidate;
}

const timestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)));
const resourceName = (pattern: RegExp) => z.string().regex(pattern);

const conferenceRecords = z.object({
  conferenceRecords: z.array(z.object({ name: resourceName(/^conferenceRecords\/[^/\s?#]+$/), startTime: timestamp })).default([]),
});
const transcripts = z.object({
  transcripts: z
    .array(z.object({ name: resourceName(/^conferenceRecords\/[^/\s?#]+\/transcripts\/[^/\s?#]+$/), state: z.string().optional(), startTime: timestamp }))
    .default([]),
  nextPageToken: z.string().optional(),
});
const entries = z.object({
  transcriptEntries: z.array(z.object({ participant: z.string().optional(), text: z.string().default(""), startTime: timestamp, endTime: timestamp.optional() })).default([]),
  nextPageToken: z.string().optional(),
});
const displayName = z.object({ displayName: z.string().optional() });
const participants = z.object({
  participants: z
    .array(z.object({ name: z.string(), signedinUser: displayName.optional(), anonymousUser: displayName.optional(), phoneUser: displayName.optional() }))
    .default([]),
  nextPageToken: z.string().optional(),
});

const isRateLimit = async (res: Response) => {
  const body: unknown = await res.json().catch(() => null);
  return JSON.stringify((body as { error?: { errors?: unknown } } | null)?.error?.errors ?? "").toLowerCase().includes("ratelimit");
};

/** GET one JSON page as `subject`. Failures are TranscriptErrors that carry no body, token, name or text. */
async function getJson<T extends z.ZodType>(subject: string, url: string, schema: T): Promise<z.infer<T>> {
  let res: Response;
  try {
    res = await googleCall(subject, SCOPE, "GET", url);
  } catch (e) {
    if (!(e instanceof CalendarError)) throw e;
    // The token exchange or the network failed. 400/401/403 from Google's token endpoint mean the delegation is not granted.
    if (e.status === 400 || e.status === 401 || e.status === 403) throw forbidden(e.status);
    throw fail("failed", e.status === undefined ? e.message : "Google sign-in failed. Try again shortly.", e.status);
  }
  if (res.status === 429 || (res.status === 403 && (await isRateLimit(res)))) throw fail("failed", "Google Meet is busy. Try again in a minute.", res.status);
  if (res.status === 401 || res.status === 403) throw forbidden(res.status);
  if (res.status === 404) throw fail("not_found", "Google Meet has no such meeting or transcript for this recruiter.", res.status);
  if (!res.ok) throw fail("failed", res.status >= 500 ? "Google Meet is unavailable. Try again shortly." : "Google Meet could not return the transcript.", res.status);
  const parsed = schema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw fail("failed", "Google Meet returned an unexpected answer.", res.status);
  return parsed.data;
}

/** Follows nextPageToken until the list is complete (bounded). `url(token)` builds the request for one page. */
async function listAll<Page extends { nextPageToken?: string }, Item>(
  subject: string,
  url: (pageToken?: string) => string,
  schema: z.ZodType<Page>,
  items: (page: Page) => Item[],
): Promise<Item[]> {
  const all: Item[] = [];
  let token: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await getJson(subject, url(token), schema);
    all.push(...items(data));
    token = data.nextPageToken;
    if (!token) return all;
  }
  throw fail("failed", "This meeting's transcript is too long to import.");
}

const withPage = (base: string, pageToken?: string) => (pageToken ? `${base}&pageToken=${encodeURIComponent(pageToken)}` : base);

/** The item that started closest to `near` (a tie goes to the later one); the newest when `near` is unknown. */
function pickSession<T extends { startTime: string }>(items: T[], near?: Date | null): T | undefined {
  const target = near?.getTime();
  const distance = (item: T) => (target === undefined || Number.isNaN(target) ? 0 : Math.abs(Date.parse(item.startTime) - target));
  return items.reduce<T | undefined>((best, item) => {
    if (!best) return item;
    const [d, bd] = [distance(item), distance(best)];
    return d < bd || (d === bd && Date.parse(item.startTime) > Date.parse(best.startTime)) ? item : best;
  }, undefined);
}

/** Recruiter-facing note when a choice was made. Counts only: no names, codes or text. */
function choiceNote(conferences: number, sessions: number, near?: Date | null): string | undefined {
  const chosen = near && !Number.isNaN(near.getTime()) ? "the one nearest the planned time" : "the newest";
  const parts: string[] = [];
  if (conferences > 1) parts.push(`${conferences} conferences used this meeting code; imported ${chosen}.`);
  if (sessions > 1) parts.push(`${sessions} transcripts in this conference; imported ${chosen}.`);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

export const googleTranscripts: TranscriptSource = {
  provider: "google",
  label: "Google Meet",
  refHint: "Meet link or meeting code",

  missing: () => googleCalendar.missing(),

  async fetch(ref, { organizerEmail, near }): Promise<TranscriptResult> {
    if (googleCalendar.missing().length > 0) throw fail("not_configured", "Google Meet transcripts are not configured.");
    const code = parseMeetingCode(ref);

    // https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords/list
    // Filter `space.meeting_code = "abc-mnop-xyz"`; the default order is start time, newest first. The code is letters and hyphens only.
    // Only the first page is read: it holds the newest records (max page size 100), the likeliest to match `near`.
    const filter = encodeURIComponent(`space.meeting_code = "${code}"`);
    const found = await getJson(organizerEmail, `${API}/conferenceRecords?filter=${filter}&pageSize=100`, conferenceRecords);
    const conference = pickSession(found.conferenceRecords, near);
    if (!conference) {
      throw fail("not_found", "No Google Meet conference was found for that meeting code in this recruiter's account. Meet keeps transcript entries for 30 days after a meeting.");
    }

    // https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts/list
    const sessions = await listAll(organizerEmail, (token) => withPage(`${API}/${conference.name}/transcripts?pageSize=100`, token), transcripts, (page) => page.transcripts);
    const chosen = pickSession(sessions, near);
    if (!chosen) throw fail("not_found", "No transcript: transcription was not turned on in this meeting.");
    // Transcript.State (…/rest/v2/conferenceRecords.transcripts): STARTED, ENDED (file not generated yet), FILE_GENERATED (ready).
    if (chosen.state === "STARTED" || chosen.state === "ENDED") throw fail("not_ready", "Google is still producing the transcript. Try again in a few minutes.");
    if (chosen.state !== "FILE_GENERATED") throw fail("failed", "Google Meet returned an unexpected transcript state.");

    // https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts.entries/list (ordered by start time)
    const spoken = await listAll(organizerEmail, (token) => withPage(`${API}/${chosen.name}/entries?pageSize=100`, token), entries, (page) => page.transcriptEntries);
    const startedAt = new Date(conference.startTime);
    const note = choiceNote(found.conferenceRecords.length, sessions.length, near);
    if (spoken.length === 0) return { segments: [], startedAt, ...(note ? { note } : {}) };

    // https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.participants/list
    // Listed once (not one get per entry). signedinUser, anonymousUser and phoneUser each carry a displayName.
    const people = await listAll(organizerEmail, (token) => withPage(`${API}/${conference.name}/participants?pageSize=250`, token), participants, (page) => page.participants);
    const names = new Map<string, string>();
    for (const person of people) {
      const name = (person.signedinUser ?? person.anonymousUser ?? person.phoneUser)?.displayName?.trim();
      if (name) names.set(person.name, name);
    }

    const conferenceStart = Date.parse(conference.startTime);
    const offset = (time: string) => Math.max(0, Date.parse(time) - conferenceStart);
    const unnamed = new Map<string, string>();
    const speakerOf = (participant = "") => {
      const known = names.get(participant);
      if (known) return known;
      if (!unnamed.has(participant)) unnamed.set(participant, `Speaker ${unnamed.size + 1}`);
      return unnamed.get(participant)!;
    };

    const segments = spoken
      .map((entry, index) => ({
        index,
        segment: {
          speaker: speakerOf(entry.participant),
          startMs: offset(entry.startTime),
          ...(entry.endTime ? { endMs: offset(entry.endTime) } : {}),
          text: entry.text.trim(),
        } satisfies TranscriptSegment,
      }))
      .filter(({ segment }) => segment.text.length > 0)
      .sort((a, b) => a.segment.startMs - b.segment.startMs || a.index - b.index)
      .map(({ segment }) => segment);
    return { segments, startedAt, ...(note ? { note } : {}) };
  },
};
