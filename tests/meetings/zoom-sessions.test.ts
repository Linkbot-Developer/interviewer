import { beforeEach, describe, expect, it, vi } from "vitest";
import { json, vtt } from "./fetch-stub";
import { transcriptFailure } from "./transcript-failure";
import {
  AI_DOWNLOAD,
  aiReady,
  aiReadyAt,
  API,
  at,
  INSTANCES_URL,
  load,
  lookupUrls,
  MEETING_ID,
  meetingCalls,
  ORGANIZER,
  PAST_MEETING_URL,
  recordingFallback,
  recordingFile,
  RECORDINGS_URL,
  REF,
  resetZoom,
  routes,
  status,
  TRANSCRIPT_URL,
  twoTranscriptFiles,
  urls,
  VTT,
  VTT_DOWNLOAD,
} from "./zoom-fixture";

const UUID = "uaFkQyFCSwya8iNYtkAw3A==";
const UUID_PATH = "uaFkQyFCSwya8iNYtkAw3A%3D%3D";
const UUID_TRANSCRIPT_URL = `${API}/v2/meetings/${UUID_PATH}/transcript`;

beforeEach(resetZoom);

describe("result shape", () => {
  it("returns segments, startedAt and no note for a UUID ref whose session start Zoom reports", async () => {
    aiReadyAt(UUID_TRANSCRIPT_URL);
    routes[PAST_MEETING_URL(UUID_PATH)] = () => json(200, { start_time: "2026-12-01T10:00:00Z" });
    const result = await (await load()).fetch(UUID, ORGANIZER);
    expect(result.segments).toHaveLength(2);
    expect(result.startedAt).toEqual(new Date("2026-12-01T10:00:00Z"));
    expect(result.note).toBeUndefined();
    expect(lookupUrls()).toEqual([PAST_MEETING_URL(UUID_PATH)]);
  });

  it("startedAt is null, not an error, when Zoom will not say when the session started", async () => {
    aiReadyAt(UUID_TRANSCRIPT_URL);
    routes[PAST_MEETING_URL(UUID_PATH)] = () => status(401);
    const result = await (await load()).fetch(UUID, ORGANIZER);
    expect(result.startedAt).toBeNull();
    expect(result.segments).toHaveLength(2);
  });

  it("takes startedAt from the cloud recording's meeting start_time", async () => {
    recordingFallback();
    routes[RECORDINGS_URL] = () => json(200, { start_time: "2026-12-02T03:00:00Z", recording_files: [recordingFile("TRANSCRIPT", { download_url: VTT_DOWNLOAD })] });
    const result = await (await load()).fetch(REF, ORGANIZER);
    expect(result.startedAt).toEqual(new Date("2026-12-02T03:00:00Z"));
    expect(lookupUrls()).toEqual([INSTANCES_URL]);
  });

  it("falls back to the earliest recording start, and notes that several transcript files were joined", async () => {
    twoTranscriptFiles();
    const result = await (await load()).fetch(REF, ORGANIZER);
    expect(result.startedAt).toEqual(new Date("2026-12-01T10:00:00Z"));
    expect(result.note).toContain("2 transcript files");
  });
});

describe("numeric ID that is a recurring or personal room", () => {
  const NEAR = new Date("2026-12-10T02:00:00Z");
  const sessions = [
    { uuid: "AAAAAAAAAAAAAAAAAAAAAA==", start_time: "2026-12-03T02:00:00Z", occurrence_id: "1" },
    { uuid: "BBBBBBBBBBBBBBBBBBBBBB==", start_time: "2026-12-10T02:20:00Z", occurrence_id: "2" },
    { uuid: "CCCCCCCCCCCCCCCCCCCCCC==", start_time: "2026-12-12T09:00:00Z", occurrence_id: "3" },
  ];
  const transcriptFor = (uuid: string) => `${API}/v2/meetings/${encodeURIComponent(uuid)}/transcript`;

  function listed(list: unknown[] = sessions) {
    routes[INSTANCES_URL] = () => json(200, { meetings: list });
    for (const s of sessions) aiReadyAt(transcriptFor(s.uuid));
  }

  it("lists the ended sessions with a plain GET and the existing bearer token", async () => {
    listed();
    await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    const lookup = at(meetingCalls());
    expect(lookup.url).toBe(INSTANCES_URL);
    expect(lookup.method).toBe("GET");
    expect(lookup.headers.authorization).toBe("Bearer token-SECRET-1");
  });

  it("reads the session that started closest to near, by its UUID, and reports its start", async () => {
    listed();
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    expect(urls()).toEqual([transcriptFor("BBBBBBBBBBBBBBBBBBBBBB=="), AI_DOWNLOAD]);
    expect(result.startedAt).toEqual(new Date("2026-12-10T02:20:00Z"));
    expect(result.note).toBe("3 sessions of this meeting ID; imported the one that started nearest the planned time.");
    expect(lookupUrls()).toEqual([INSTANCES_URL]);
  });

  it("is closest in either direction: a session just before near beats one far after", async () => {
    listed();
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: new Date("2026-12-03T05:00:00Z") });
    expect(result.startedAt).toEqual(new Date("2026-12-03T02:00:00Z"));
    expect(urls()[0]).toBe(transcriptFor("AAAAAAAAAAAAAAAAAAAAAA=="));
  });

  it("takes the newest session when there is no near, whatever order Zoom lists them in", async () => {
    listed([sessions[2], sessions[0], sessions[1]]);
    const result = await (await load()).fetch(REF, ORGANIZER);
    expect(result.startedAt).toEqual(new Date("2026-12-12T09:00:00Z"));
    expect(urls()[0]).toBe(transcriptFor("CCCCCCCCCCCCCCCCCCCCCC=="));
    expect(result.note).toBe("3 sessions of this meeting ID; imported the one that started most recently.");
  });

  it.each([[null], [new Date("not a date")]])("treats %s as no near", async (near) => {
    listed();
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near });
    expect(result.startedAt).toEqual(new Date("2026-12-12T09:00:00Z"));
  });

  it("prefers the newer session when two are equally close", async () => {
    listed();
    const midpoint = new Date((Date.parse("2026-12-03T02:00:00Z") + Date.parse("2026-12-10T02:20:00Z")) / 2);
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: midpoint });
    expect(result.startedAt).toEqual(new Date("2026-12-10T02:20:00Z"));
  });

  it("makes no note for a single session, and still reports its start", async () => {
    listed([sessions[1]]);
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    expect(result.note).toBeUndefined();
    expect(result.startedAt).toEqual(new Date("2026-12-10T02:20:00Z"));
  });

  it("double-encodes a session UUID that starts with a slash", async () => {
    const uuid = "/ajXp112QmuoKj4854875==";
    routes[INSTANCES_URL] = () => json(200, { meetings: [{ uuid, start_time: "2026-12-10T02:00:00Z" }] });
    aiReadyAt(`${API}/v2/meetings/%252FajXp112QmuoKj4854875%253D%253D/transcript`);
    await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    expect(urls()[0]).toBe(`${API}/v2/meetings/%252FajXp112QmuoKj4854875%253D%253D/transcript`);
  });

  it("uses the chosen session for the recording fallback too", async () => {
    listed();
    const bPath = encodeURIComponent("BBBBBBBBBBBBBBBBBBBBBB==");
    routes[transcriptFor("BBBBBBBBBBBBBBBBBBBBBB==")] = () => status(404);
    routes[`${API}/v2/meetings/${bPath}/recordings`] = () => json(200, { recording_files: [recordingFile("TRANSCRIPT", { download_url: VTT_DOWNLOAD })] });
    routes[VTT_DOWNLOAD] = () => vtt(VTT);
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    expect(urls()).toEqual([transcriptFor("BBBBBBBBBBBBBBBBBBBBBB=="), `${API}/v2/meetings/${bPath}/recordings`, VTT_DOWNLOAD]);
    expect(result.startedAt).toEqual(new Date("2026-12-10T02:20:00Z"));
  });

  it.each([401, 403, 404])("falls back to Zoom's latest session, with a note to paste the UUID, when listing answers %i", async (code) => {
    aiReady();
    routes[INSTANCES_URL] = () => status(code);
    routes[PAST_MEETING_URL(MEETING_ID)] = () => json(200, { start_time: "2026-12-09T01:00:00Z" });
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    expect(urls()[0]).toBe(TRANSCRIPT_URL);
    expect(result.note).toContain("paste the meeting UUID");
    expect(result.startedAt).toEqual(new Date("2026-12-09T01:00:00Z"));
    expect(lookupUrls()).toEqual([INSTANCES_URL, PAST_MEETING_URL(MEETING_ID)]);
  });

  it("failed (not silently the wrong interview) when listing hits a rate limit or server error", async () => {
    for (const code of [429, 500]) {
      routes[INSTANCES_URL] = () => status(code);
      const err = await transcriptFailure((await load()).fetch(REF, { ...ORGANIZER, near: NEAR }));
      expect(err.kind).toBe("failed");
      expect(urls()).toEqual([]);
    }
  });

  it("does not list sessions for a UUID ref", async () => {
    aiReadyAt(UUID_TRANSCRIPT_URL);
    await (await load()).fetch(UUID, { ...ORGANIZER, near: NEAR });
    expect(urls()[0]).toBe(UUID_TRANSCRIPT_URL);
    expect(lookupUrls()).not.toContain(INSTANCES_URL);
  });

  it("the note carries no ids, names or transcript text", async () => {
    listed();
    const result = await (await load()).fetch(REF, { ...ORGANIZER, near: NEAR });
    for (const forbidden of [MEETING_ID, "BBBB", "Priya", "Dewi", "loud and clear", "token-SECRET", ORGANIZER.organizerEmail]) {
      expect(result.note).not.toContain(forbidden);
    }
  });
});
