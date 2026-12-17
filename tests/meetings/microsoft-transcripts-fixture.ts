import { vi } from "vitest";
import type { TranscriptSegment } from "@/lib/meetings/transcript-types";
import { json, stubFetch, vtt, type Call } from "./fetch-stub";
import { isTokenCall, tokenResponse } from "./microsoft-fixture";

export const ORGANIZER = "recruiter@agency.example.com";
export const JOIN =
  "https://teams.microsoft.com/l/meetup-join/19%3ameeting_NDRiZjRi%40thread.v2/0?context=%7b%22Tid%22%3a%22t-1%22%2c%22Oid%22%3a%22o-1%22%7d";
export const MEETING_ID = "MSo1N2Y5==";
export const TRANSCRIPT_ID = "MSMjMCMj/abc=";
export const VTT = "WEBVTT\n\n00:00:16.246 --> 00:00:17.726\n<v Jordan Candidate>My salary expectation is private.</v>\n";

export const GRAPH = "https://graph.microsoft.com/v1.0";
export const USER = "/users/recruiter%40agency.example.com";
export const LOOKUP_URL = `${GRAPH}${USER}/onlineMeetings?$filter=JoinWebUrl%20eq%20'${encodeURIComponent(JOIN)}'`;
export const LIST_URL = `${GRAPH}${USER}/onlineMeetings/${encodeURIComponent(MEETING_ID)}/transcripts`;
export const contentUrl = (id: string) => `${LIST_URL}/${encodeURIComponent(id)}/content`;

export const SEGMENTS: TranscriptSegment[] = [
  { speaker: "Anna Recruiter", startMs: 1000, endMs: 4000, text: "Hello and welcome." },
  { speaker: "Jordan Candidate", startMs: 4500, text: "Thank you." },
];

type Responder = (call: Call) => Response;

export interface Routes {
  lookup?: Responder;
  list?: Responder;
  content?: Responder;
}

export let calls: Call[] = [];
export let parseVtt: ReturnType<typeof vi.fn>;

const meeting = () => json(200, { value: [{ id: MEETING_ID, joinWebUrl: JOIN }] });
const oneTranscript = () =>
  json(200, { value: [{ id: TRANSCRIPT_ID, createdDateTime: "2027-01-10T09:00:00Z", endDateTime: "2027-01-10T09:45:00Z" }] });

/** Stubs fetch with a token endpoint that always succeeds; each Graph step answers the happy path unless `routes` overrides it. */
export function stubGraph(routes: Routes = {}) {
  calls = stubFetch((call) => {
    if (isTokenCall(call)) return tokenResponse();
    if (call.url.includes("/onlineMeetings?$filter=")) return (routes.lookup ?? meeting)(call);
    if (call.url.endsWith("/content")) return (routes.content ?? (() => vtt(VTT)))(call);
    if (call.url.includes("/transcripts")) return (routes.list ?? oneTranscript)(call);
    return json(500, {});
  });
}

export const graphCalls = () => calls.filter((c) => !isTokenCall(c));

/** Imports a fresh microsoftTranscripts whose mocked parseVtt returns SEGMENTS. The test file must mock "@/lib/meetings/transcripts/parse". */
export async function load() {
  vi.resetModules();
  parseVtt = (await import("@/lib/meetings/transcripts/parse")).parseVtt as unknown as ReturnType<typeof vi.fn>;
  parseVtt.mockReset();
  parseVtt.mockReturnValue(SEGMENTS);
  return (await import("@/lib/meetings/transcripts/microsoft")).microsoftTranscripts;
}
