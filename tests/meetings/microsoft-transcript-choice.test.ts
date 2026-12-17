import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptSegment } from "@/lib/meetings/transcript-types";
import { json, vtt } from "./fetch-stub";
import { stubMicrosoftEnv } from "./microsoft-fixture";
import {
  contentUrl,
  graphCalls,
  JOIN,
  LIST_URL,
  load,
  MEETING_ID,
  ORGANIZER,
  parseVtt,
  SEGMENTS,
  stubGraph,
} from "./microsoft-transcripts-fixture";
import { transcriptFailure } from "./transcript-failure";

vi.mock("@/lib/meetings/transcripts/parse", () => ({ parseVtt: vi.fn() }));

beforeEach(stubMicrosoftEnv);

describe("which transcript, and when it started", () => {
  const three = () =>
    json(200, {
      value: [
        { id: "mon", createdDateTime: "2027-01-04T09:00:00Z" },
        { id: "wed", createdDateTime: "2027-01-06T09:05:00Z" },
        { id: "fri", createdDateTime: "2027-01-08T09:00:00Z" },
      ],
    });
  const contentId = () => graphCalls().find((c) => c.url.endsWith("/content"))!.url;

  it("reports the start of the single transcript and adds no note", async () => {
    stubGraph();
    const r = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(r.startedAt).toEqual(new Date("2027-01-10T09:00:00Z"));
    expect(r.note).toBeUndefined();
  });

  it("without `near`: the newest transcript, its start, and a note that several existed", async () => {
    stubGraph({ list: three });
    const r = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(contentId()).toBe(contentUrl("fri"));
    expect(r.startedAt).toEqual(new Date("2027-01-08T09:00:00Z"));
    expect(r.note).toBe("3 transcripts in this meeting; imported the newest.");
  });

  it("with `near`: the transcript that started closest to it, in either direction", async () => {
    stubGraph({ list: three });
    const s = await load();
    const r = await s.fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2027-01-06T08:00:00Z") });
    expect(contentId()).toBe(contentUrl("wed"));
    expect(r.startedAt).toEqual(new Date("2027-01-06T09:05:00Z"));
    expect(r.note).toBe("3 transcripts in this meeting; imported the one nearest the planned time.");

    stubGraph({ list: three });
    await s.fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2027-01-03T00:00:00Z") });
    expect(contentId()).toBe(contentUrl("mon"));
  });

  it("an older transcript wins when it is nearer than the newest", async () => {
    stubGraph({ list: three });
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2027-01-04T10:00:00Z") });
    expect(contentId()).toBe(contentUrl("mon"));
  });

  it("considers transcripts on every page", async () => {
    const next = `${LIST_URL}?$skiptoken=PAGE2`;
    stubGraph({
      list: (c) =>
        c.url === next
          ? json(200, { value: [{ id: "page2", createdDateTime: "2027-02-01T00:00:00Z" }] })
          : json(200, { value: [{ id: "page1", createdDateTime: "2027-01-01T00:00:00Z" }], "@odata.nextLink": next }),
    });
    const r = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2027-01-02T00:00:00Z") });
    expect(contentId()).toBe(contentUrl("page1"));
    expect(r.note).toContain("2 transcripts");
  });

  it("treats a null or invalid `near` as absent", async () => {
    for (const near of [null, new Date("nope")]) {
      stubGraph({ list: three });
      await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER, near });
      expect(contentId()).toBe(contentUrl("fri"));
    }
  });

  it("a transcript without a usable start: startedAt is null", async () => {
    stubGraph({ list: () => json(200, { value: [{ id: "x" }] }) });
    const r = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(r.startedAt).toBeNull();
    expect(r.note).toBeUndefined();
  });

  it("a transcript with a start is preferred over one without when `near` is given", async () => {
    stubGraph({ list: () => json(200, { value: [{ id: "unknown" }, { id: "known", createdDateTime: "2027-01-01T00:00:00Z" }] }) });
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2030-01-01T00:00:00Z") });
    expect(contentId()).toBe(contentUrl("known"));
  });

  it("the note carries no names, text, ids or links", async () => {
    stubGraph({ list: three });
    const r = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2027-01-06T08:00:00Z") });
    for (const value of [JOIN, "NDRiZjRi", "Jordan", "Anna", MEETING_ID, ORGANIZER, "wed"]) expect(r.note).not.toContain(value);
  });
});

describe("transcript content", () => {
  it("returns segments oldest first, keeping speaker names", async () => {
    stubGraph();
    const s = await load();
    parseVtt.mockReturnValue([
      { speaker: "Jordan Candidate", startMs: 9000, text: "third" },
      { speaker: "Anna Recruiter", startMs: 1000, text: "first" },
      { speaker: "Jordan Candidate", startMs: 1000, text: "second, same start" },
    ] satisfies TranscriptSegment[]);
    const { segments: out } = await s.fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(out.map((x) => x.text)).toEqual(["first", "second, same start", "third"]);
    expect(out.map((x) => x.speaker)).toEqual(["Anna Recruiter", "Jordan Candidate", "Jordan Candidate"]);
  });

  it("with the real VTT parser: speaker names and time order survive end to end", async () => {
    const real = await vi.importActual<typeof import("@/lib/meetings/transcripts/parse")>("@/lib/meetings/transcripts/parse");
    const text =
      "WEBVTT\n\n" +
      "00:00:20.000 --> 00:00:22.000\n<v Jordan Candidate>Second line.</v>\n\n" +
      "00:00:05.500 --> 00:00:08.000\n<v Anna Recruiter>First line.</v>\n";
    stubGraph({ content: () => vtt(text) });
    const s = await load();
    parseVtt.mockImplementation(real.parseVtt);
    const { segments: out } = await s.fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(out.map((x) => [x.speaker, x.startMs, x.text])).toEqual([
      ["Anna Recruiter", 5500, "First line."],
      ["Jordan Candidate", 20000, "Second line."],
    ]);
  });

  it("retries with the unattributed format when the tenant disallows speaker attribution", async () => {
    let n = 0;
    stubGraph({
      content: () =>
        n++ === 0
          ? json(403, { error: { code: "Forbidden", innerError: { code: "SpeakerAttributionNotAllowed" } } })
          : new Response("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n", { status: 200 }),
    });
    const out = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(out.segments).toEqual(SEGMENTS);
    const contentCalls = graphCalls().filter((c) => c.url.endsWith("/content"));
    expect(contentCalls.map((c) => c.headers.accept)).toEqual(["text/vtt", "application/vnd.microsoft.graph.transcript+text"]);
  });

  it("reports forbidden if the unattributed retry is refused too", async () => {
    stubGraph({ content: () => json(403, { error: { innerError: { code: "SpeakerAttributionNotAllowed" } } }) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("forbidden");
    expect(graphCalls().filter((c) => c.url.endsWith("/content"))).toHaveLength(2);
  });
});
