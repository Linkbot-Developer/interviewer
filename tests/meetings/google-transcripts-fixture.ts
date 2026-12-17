import { vi } from "vitest";
import { json, stubFetch, type Call } from "./fetch-stub";
import { stubGoogleEnv, TOKEN_URL } from "./google-fixture";

export const CODE = "abc-mnop-xyz";
export const REF = `https://meet.google.com/${CODE}?authuser=1`;
export const API = "https://meet.googleapis.com/v2";
export const REC = "conferenceRecords/rec1";
export const TRANSCRIPT = `${REC}/transcripts/tr1`;
export const RECORDS_URL = `${API}/conferenceRecords?filter=space.meeting_code%20%3D%20%22${CODE}%22&pageSize=100`;
export const TRANSCRIPTS_URL = `${API}/${REC}/transcripts?pageSize=100`;
export const ENTRIES_URL = `${API}/${TRANSCRIPT}/entries?pageSize=100`;
export const PARTICIPANTS_URL = `${API}/${REC}/participants?pageSize=250`;

type Route = () => Response;

export let calls: Call[] = [];

/** Answers each request by its exact URL from `table`, and the token endpoint with token-1 unless `table` replaces it. An unknown URL fails the test. */
export function serveMeet(table: Record<string, Route>) {
  calls = stubFetch((call) => {
    const route = table[call.url] ?? (call.url === TOKEN_URL ? () => json(200, { access_token: "token-1", expires_in: 3599 }) : undefined);
    if (!route) throw new Error(`unexpected request ${call.url}`);
    return route();
  });
}

export const record = (name: string, startTime: string) => ({ name, startTime });

/** Serves conference rec1 with one finished transcript that has no speech, then `extra`. */
export const readyRoutes = (extra: Record<string, Route> = {}) =>
  serveMeet({
    [RECORDS_URL]: () => json(200, { conferenceRecords: [record(REC, "2027-01-10T02:00:00Z")] }),
    [TRANSCRIPTS_URL]: () => json(200, { transcripts: [{ name: TRANSCRIPT, state: "FILE_GENERATED", startTime: "2027-01-10T02:00:05Z" }] }),
    [ENTRIES_URL]: () => json(200, { transcriptEntries: [] }),
    [PARTICIPANTS_URL]: () => json(200, { participants: [] }),
    ...extra,
  });

export function resetMeet() {
  stubGoogleEnv();
  serveMeet({});
}

/** Returns a freshly loaded Google Meet transcript source, with an empty token cache. */
export async function load() {
  vi.resetModules();
  return (await import("@/lib/meetings/transcripts/google")).googleTranscripts;
}

export const meetCalls = () => calls.filter((c) => c.url.startsWith(API));
