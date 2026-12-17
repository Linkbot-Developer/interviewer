import { expect } from "vitest";
import type { TranscriptSource } from "@/lib/meetings/transcript-types";
import { json } from "./fetch-stub";
import { APP_SECRET, calls, resetLark, routeOf, stubLark, TOKEN, type Reply } from "./lark-fixture";

export const MINUTE = "obcnq3b9jl72l83w4f149w9c";
export const MEETING = "6911188411932033028";
export const SPEECH = "CONFIDENTIAL-SPEECH";
export const MINUTES_LINK = `https://agency.larksuite.com/minutes/${MINUTE}`;
export const OPTS = { organizerEmail: "recruiter@agency.example" };
export const STARTED = "2026-12-20T02:00:00.000Z";

export const RECORDING_ROUTE = `GET /open-apis/vc/v1/meetings/${MEETING}/recording`;
export const TRANSCRIPT_ROUTE = `GET /open-apis/minutes/v1/minutes/${MINUTE}/transcript`;
export const MEETING_ROUTE = `GET /open-apis/vc/v1/meetings/${MEETING}`;

const SRT = [
  "2",
  "00:00:07,000 --> 00:00:10,000",
  `Dewi Lestari: I led the month-end close. ${SPEECH}`,
  "",
  "1",
  "00:00:01,000 --> 00:00:05,000",
  "Rina Tan: Tell me about your experience.",
  "",
].join("\n");

export const file = (text: string) => new Response(text, { status: 200, headers: { "content-type": "application/octet-stream" } });

export const stubMinutes = (overrides: Record<string, Reply> = {}) =>
  stubLark({
    [RECORDING_ROUTE]: () => json(200, { code: 0, msg: "success", data: { recording: { url: `https://www.larksuite.com//minutes/${MINUTE}`, duration: "30000" } } }),
    [TRANSCRIPT_ROUTE]: () => file(SRT),
    [MEETING_ROUTE]: () => json(200, { code: 0, msg: "success", data: { meeting: { id: MEETING, start_time: String(Date.parse(STARTED) / 1000), end_time: "1797733800" } } }),
    ...overrides,
  });

export let source: TranscriptSource;

export async function loadLarkTranscripts() {
  resetLark();
  ({ larkTranscripts: source } = await import("@/lib/meetings/transcripts/lark"));
}

export const routes = () => calls.map(routeOf);

export function expectNoLeak(e: Error) {
  for (const secret of [APP_SECRET, TOKEN, SPEECH, "Dewi", "Rina", MINUTE, MEETING, "Bearer"]) expect(e.message).not.toContain(secret);
}
