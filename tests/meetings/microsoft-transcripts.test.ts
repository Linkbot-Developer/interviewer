import { beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "./fetch-stub";
import { isTokenCall, SECRET, stubMicrosoftEnv, TOKEN } from "./microsoft-fixture";
import {
  calls,
  contentUrl,
  GRAPH,
  graphCalls,
  JOIN,
  LIST_URL,
  load,
  LOOKUP_URL,
  ORGANIZER,
  parseVtt,
  SEGMENTS,
  stubGraph,
  TRANSCRIPT_ID,
  USER,
  VTT,
} from "./microsoft-transcripts-fixture";
import { transcriptFailure } from "./transcript-failure";

vi.mock("@/lib/meetings/transcripts/parse", () => ({ parseVtt: vi.fn() }));

beforeEach(stubMicrosoftEnv);

describe("microsoftTranscripts identity", () => {
  it("identifies itself", async () => {
    const s = await load();
    expect(s.provider).toBe("microsoft");
    expect(s.label).toBe("Microsoft Teams");
    expect(s.refHint).toBe("Teams meeting link");
  });
});

describe("missing()", () => {
  it("is empty when the three required variables are set", async () => {
    expect((await load()).missing()).toEqual([]);
  });

  it("lists exactly the unset required variables, never values", async () => {
    vi.stubEnv("MS_TENANT_ID", "");
    vi.stubEnv("MS_CLIENT_SECRET", "  ");
    const m = (await load()).missing();
    expect(m).toEqual(["MS_TENANT_ID", "MS_CLIENT_SECRET"]);
    expect(JSON.stringify(m)).not.toContain("client-1");
  });

  it("fetch() refuses with not_configured and makes no network call", async () => {
    vi.stubEnv("MS_CLIENT_ID", "");
    stubGraph();
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_configured");
    expect(err.provider).toBe("microsoft");
    expect(err.message).toContain("MS_CLIENT_ID");
    expect(err.message).not.toContain(SECRET);
    expect(calls).toHaveLength(0);
  });
});

describe("ref parsing", () => {
  const accepted: Array<[string, string]> = [
    ["meetup-join link", JOIN],
    ["link with surrounding whitespace", `  ${JOIN}\n`],
    ["newer /meet/ link", "https://teams.microsoft.com/meet/9876543210123?p=AbCdEf123"],
    ["upper-case host", JOIN.replace("teams.microsoft.com", "Teams.Microsoft.com")],
  ];

  it.each(accepted)("accepts a %s and filters on it as pasted (trimmed)", async (_name, ref) => {
    stubGraph();
    await (await load()).fetch(ref, { organizerEmail: ORGANIZER });
    const sent = ref.trim();
    expect(graphCalls()[0]!.url).toBe(`${GRAPH}${USER}/onlineMeetings?$filter=JoinWebUrl%20eq%20'${encodeURIComponent(sent)}'`);
  });

  const rejected: Array<[string, string]> = [
    ["empty", ""],
    ["blank", "   "],
    ["a bare meeting id", "123 456 789 00"],
    ["a bare thread id", "19:meeting_NDRiZjRi@thread.v2"],
    ["another host", "https://example.com/l/meetup-join/abc"],
    ["a look-alike host", "https://teams.microsoft.com.evil.example/l/meetup-join/abc"],
    ["a host only in the query", "https://evil.example/?u=https://teams.microsoft.com/l/meetup-join/abc"],
    ["plain http", "http://teams.microsoft.com/l/meetup-join/abc"],
    ["the Teams home page", "https://teams.microsoft.com/"],
    ["a Teams path that is not a meeting", "https://teams.microsoft.com/l/chat/0/0?users=a@b.c"],
    ["a link with inner whitespace", "https://teams.microsoft.com/l/meetup-join/a b"],
    ["free text around a link", `Join here: ${JOIN} thanks`],
  ];

  it.each(rejected)("rejects %s with bad_ref and no network call", async (_name, ref) => {
    stubGraph();
    const err = await transcriptFailure((await load()).fetch(ref, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("bad_ref");
    expect(err.provider).toBe("microsoft");
    expect(calls).toHaveLength(0);
    if (ref.trim()) expect(err.message).not.toContain(ref.trim());
  });

  it("doubles a single quote so a pasted link cannot break out of the $filter literal", async () => {
    stubGraph();
    const ref = "https://teams.microsoft.com/l/meetup-join/a'b";
    await (await load()).fetch(ref, { organizerEmail: ORGANIZER });
    expect(graphCalls()[0]!.url).toBe(
      `${GRAPH}${USER}/onlineMeetings?$filter=JoinWebUrl%20eq%20'${encodeURIComponent("https://teams.microsoft.com/l/meetup-join/a''b")}'`,
    );
  });

  it("needs an organizer", async () => {
    stubGraph();
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: "  " }));
    expect(err.kind).toBe("failed");
    expect(calls).toHaveLength(0);
  });
});

describe("request chain", () => {
  it("resolves the meeting, lists transcripts, then downloads the newest as text/vtt", async () => {
    stubGraph();
    const result = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });

    expect(result.segments).toEqual(SEGMENTS);
    expect(parseVtt).toHaveBeenCalledExactlyOnceWith(VTT);

    const gc = graphCalls();
    expect(gc.map((c) => [c.method, c.url])).toEqual([
      ["GET", LOOKUP_URL],
      ["GET", LIST_URL],
      ["GET", contentUrl(TRANSCRIPT_ID)],
    ]);
    for (const c of gc) {
      expect(c.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(c.body).toBeUndefined();
    }
    expect(gc[2]!.headers.accept).toBe("text/vtt");
  });

  it("uses one client-credentials token for the whole chain", async () => {
    stubGraph();
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(calls.filter(isTokenCall)).toHaveLength(1);
  });

  it("only touches transcript and meeting-lookup endpoints, never recordings or media", async () => {
    stubGraph();
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    for (const c of graphCalls()) {
      expect(c.url).toMatch(/\/onlineMeetings(\?|\/[^/]+\/transcripts)/);
      expect(c.url).not.toMatch(/recording|attendee|video|audio/i);
    }
  });

  it("picks the newest transcript by createdDateTime, whatever the list order", async () => {
    stubGraph({
      list: () =>
        json(200, {
          value: [
            { id: "old", createdDateTime: "2027-01-09T09:00:00Z" },
            { id: "newest", createdDateTime: "2027-01-10T09:00:00.5Z" },
            { id: "mid", createdDateTime: "2027-01-10T09:00:00Z" },
          ],
        }),
    });
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(graphCalls()[2]!.url).toBe(contentUrl("newest"));
  });

  it("follows @odata.nextLink across pages and considers every page", async () => {
    const next = `${LIST_URL}?$skiptoken=PAGE2`;
    stubGraph({
      list: (c) =>
        c.url === next
          ? json(200, { value: [{ id: "page2-newest", createdDateTime: "2027-02-01T00:00:00Z" }] })
          : json(200, { value: [{ id: "page1", createdDateTime: "2027-01-01T00:00:00Z" }], "@odata.nextLink": next }),
    });
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    const gc = graphCalls();
    expect(gc.map((c) => c.url)).toEqual([LOOKUP_URL, LIST_URL, next, contentUrl("page2-newest")]);
    expect(gc[2]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("never sends the token to a nextLink outside the Graph host", async () => {
    stubGraph({
      list: () => json(200, { value: [{ id: "a", createdDateTime: "2027-01-01T00:00:00Z" }], "@odata.nextLink": "https://evil.example/steal" }),
    });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(calls.some((c) => c.url.startsWith("https://evil.example"))).toBe(false);
  });

  it("stops following a nextLink loop", async () => {
    const next = `${LIST_URL}?$skiptoken=LOOP`;
    stubGraph({ list: () => json(200, { value: [{ id: "a", createdDateTime: "2027-01-01T00:00:00Z" }], "@odata.nextLink": next }) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(graphCalls().length).toBeLessThanOrEqual(12);
  });

  it("uses national-cloud bases when configured", async () => {
    vi.stubEnv("MS_GRAPH_BASE", "https://graph.microsoft.us/");
    vi.stubEnv("MS_LOGIN_BASE", "https://login.microsoftonline.us");
    stubGraph();
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(graphCalls().every((c) => c.url.startsWith("https://graph.microsoft.us/v1.0/users/"))).toBe(true);
  });
});
