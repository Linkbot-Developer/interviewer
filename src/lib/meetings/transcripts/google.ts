// Transcript of a Google Meet interview, read as text entries from the Meet REST API while impersonating the recruiter.

import { z } from "zod";
import { googleCall, googleCalendar } from "../google";
import { readJson } from "../http";
import { CalendarError } from "../types";
import { TranscriptError, type TranscriptErrorKind, type TranscriptResult, type TranscriptSegment, type TranscriptSource } from "../transcript-types";

const PROVIDER = "google";
const API = "https://meet.googleapis.com/v2";
const SCOPE = "https://www.googleapis.com/auth/meetings.space.readonly";
const MAX_PAGES = 100;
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
function parseMeetingCode(ref: string): string {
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

const conferenceRecords = z.object({
  conferenceRecords: z.array(z.object({ name: z.string().regex(/^conferenceRecords\/[^/\s?#]+$/), startTime: timestamp })).default([]),
});
const transcripts = z.object({
  transcripts: z
    .array(z.object({ name: z.string().regex(/^conferenceRecords\/[^/\s?#]+\/transcripts\/[^/\s?#]+$/), state: z.string().optional(), startTime: timestamp }))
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

type Entry = z.infer<typeof entries>["transcriptEntries"][number];

const isRateLimit = async (res: Response) => {
  const body = await readJson(res);
  return JSON.stringify((body as { error?: { errors?: unknown } } | null)?.error?.errors ?? "").toLowerCase().includes("ratelimit");
};

/** GET one JSON page as `subject`. Failures are TranscriptErrors that carry no body, token, name or text. */
async function getJson<T extends z.ZodType>(subject: string, url: string, schema: T): Promise<z.infer<T>> {
  let res: Response;
  try {
    res = await googleCall(subject, SCOPE, "GET", url);
  } catch (e) {
    if (!(e instanceof CalendarError)) throw e;
    if (e.status === 400 || e.status === 401 || e.status === 403) throw forbidden(e.status);
    throw fail("failed", e.status === undefined ? e.message : "Google sign-in failed. Try again shortly.", e.status);
  }
  if (res.status === 429 || (res.status === 403 && (await isRateLimit(res)))) throw fail("failed", "Google Meet is busy. Try again in a minute.", res.status);
  if (res.status === 401 || res.status === 403) throw forbidden(res.status);
  if (res.status === 404) throw fail("not_found", "Google Meet has no such meeting or transcript for this recruiter.", res.status);
  if (!res.ok) throw fail("failed", res.status >= 500 ? "Google Meet is unavailable. Try again shortly." : "Google Meet could not return the transcript.", res.status);
  const parsed = schema.safeParse(await readJson(res));
  if (!parsed.success) throw fail("failed", "Google Meet returned an unexpected answer.", res.status);
  return parsed.data;
}

/** Follows nextPageToken until the list is complete, for at most MAX_PAGES pages. `url(token)` builds the request for one page. */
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

/** Display name per participant resource name, for the participants that have one. */
async function participantNames(subject: string, conferenceName: string): Promise<Map<string, string>> {
  const people = await listAll(subject, (token) => withPage(`${API}/${conferenceName}/participants?pageSize=250`, token), participants, (page) => page.participants);
  const names = new Map<string, string>();
  for (const person of people) {
    const name = (person.signedinUser ?? person.anonymousUser ?? person.phoneUser)?.displayName?.trim();
    if (name) names.set(person.name, name);
  }
  return names;
}

/** Non-empty entries as segments ordered by start, offset from the conference start; unnamed participants become "Speaker N". */
function toSegments(spoken: Entry[], conferenceStartTime: string, names: Map<string, string>): TranscriptSegment[] {
  const conferenceStart = Date.parse(conferenceStartTime);
  const offset = (time: string) => Math.max(0, Date.parse(time) - conferenceStart);
  const unnamed = new Map<string, string>();
  const speakerOf = (participant = "") => {
    const known = names.get(participant);
    if (known) return known;
    if (!unnamed.has(participant)) unnamed.set(participant, `Speaker ${unnamed.size + 1}`);
    return unnamed.get(participant)!;
  };
  return spoken
    .map(
      (entry): TranscriptSegment => ({
        speaker: speakerOf(entry.participant),
        startMs: offset(entry.startTime),
        ...(entry.endTime ? { endMs: offset(entry.endTime) } : {}),
        text: entry.text.trim(),
      }),
    )
    .filter((segment) => segment.text.length > 0)
    .sort((a, b) => a.startMs - b.startMs);
}

export const googleTranscripts: TranscriptSource = {
  provider: "google",
  label: "Google Meet",
  refHint: "Meet link or meeting code",

  missing: () => googleCalendar.missing(),

  async fetch(ref, { organizerEmail, near }): Promise<TranscriptResult> {
    if (googleCalendar.missing().length > 0) throw fail("not_configured", "Google Meet transcripts are not configured.");
    const code = parseMeetingCode(ref);

    const filter = encodeURIComponent(`space.meeting_code = "${code}"`);
    const found = await getJson(organizerEmail, `${API}/conferenceRecords?filter=${filter}&pageSize=100`, conferenceRecords);
    const conference = pickSession(found.conferenceRecords, near);
    if (!conference) {
      throw fail("not_found", "No Google Meet conference was found for that meeting code in this recruiter's account. Meet keeps transcript entries for 30 days after a meeting.");
    }

    const sessions = await listAll(organizerEmail, (token) => withPage(`${API}/${conference.name}/transcripts?pageSize=100`, token), transcripts, (page) => page.transcripts);
    const chosen = pickSession(sessions, near);
    if (!chosen) throw fail("not_found", "No transcript: transcription was not turned on in this meeting.");
    if (chosen.state === "STARTED" || chosen.state === "ENDED") throw fail("not_ready", "Google is still producing the transcript. Try again in a few minutes.");
    if (chosen.state !== "FILE_GENERATED") throw fail("failed", "Google Meet returned an unexpected transcript state.");

    const spoken = await listAll(organizerEmail, (token) => withPage(`${API}/${chosen.name}/entries?pageSize=100`, token), entries, (page) => page.transcriptEntries);
    const segments = spoken.length === 0 ? [] : toSegments(spoken, conference.startTime, await participantNames(organizerEmail, conference.name));
    const note = choiceNote(found.conferenceRecords.length, sessions.length, near);
    return { segments, startedAt: new Date(conference.startTime), ...(note ? { note } : {}) };
  },
};
