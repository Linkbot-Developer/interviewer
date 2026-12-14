import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptSegment } from "@/lib/meetings/transcript-types";

// parseVtt belongs to another module; this suite checks what we hand it and what we do with its output.
vi.mock("@/lib/meetings/transcripts/parse", () => ({ parseVtt: vi.fn() }));

const SECRET = "s3cr3t-client-value";
const TOKEN = "tok-abc.def.ghi";
const ORGANIZER = "recruiter@agency.example.com";
const JOIN =
  "https://teams.microsoft.com/l/meetup-join/19%3ameeting_NDRiZjRi%40thread.v2/0?context=%7b%22Tid%22%3a%22t-1%22%2c%22Oid%22%3a%22o-1%22%7d";
const MEETING_ID = "MSo1N2Y5==";
const TRANSCRIPT_ID = "MSMjMCMj/abc=";
const VTT = "WEBVTT\n\n00:00:16.246 --> 00:00:17.726\n<v Jordan Candidate>My salary expectation is private.</v>\n";

const GRAPH = "https://graph.microsoft.com/v1.0";
const USER = "/users/recruiter%40agency.example.com";
const LOOKUP_URL = `${GRAPH}${USER}/onlineMeetings?$filter=JoinWebUrl%20eq%20'${encodeURIComponent(JOIN)}'`;
const LIST_URL = `${GRAPH}${USER}/onlineMeetings/${encodeURIComponent(MEETING_ID)}/transcripts`;
const contentUrl = (id: string) => `${LIST_URL}/${encodeURIComponent(id)}/content`;

const SEGMENTS: TranscriptSegment[] = [
  { speaker: "Anna Recruiter", startMs: 1000, endMs: 4000, text: "Hello and welcome." },
  { speaker: "Jordan Candidate", startMs: 4500, text: "Thank you." },
];

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}
type Responder = (call: Call) => Response;

let calls: Call[];
let parseVtt: ReturnType<typeof vi.fn>;
let TranscriptError: typeof import("@/lib/meetings/transcript-types").TranscriptError;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const vtt = (text = VTT) => new Response(text, { status: 200, headers: { "content-type": "text/vtt" } });

const meeting = () => json({ value: [{ id: MEETING_ID, joinWebUrl: JOIN }] });
const oneTranscript = (id = TRANSCRIPT_ID) =>
  json({ value: [{ id, createdDateTime: "2027-01-10T09:00:00Z", endDateTime: "2027-01-10T09:45:00Z" }] });

interface Routes {
  lookup?: Responder;
  list?: Responder;
  content?: Responder;
}

/** Stubs fetch. Token requests succeed; the three Graph steps default to a happy path. */
function stubFetch(routes: Routes = {}) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call: Call = {
        url,
        method: init.method ?? "GET",
        headers: Object.fromEntries(new Headers(init.headers).entries()),
        body: typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : undefined,
      };
      calls.push(call);
      if (url.includes("/oauth2/v2.0/token")) return json({ access_token: TOKEN, expires_in: 3599 });
      if (url.includes("/onlineMeetings?$filter=")) return (routes.lookup ?? meeting)(call);
      if (url.endsWith("/content")) return (routes.content ?? (() => vtt()))(call);
      if (url.includes("/transcripts")) return (routes.list ?? (() => oneTranscript()))(call);
      return json({}, 500);
    }),
  );
}

const graphCalls = () => calls.filter((c) => !c.url.includes("/oauth2/v2.0/token"));

async function load() {
  vi.resetModules(); // fresh token cache per test; mocks stay registered
  ({ TranscriptError } = await import("@/lib/meetings/transcript-types"));
  parseVtt = (await import("@/lib/meetings/transcripts/parse")).parseVtt as unknown as ReturnType<typeof vi.fn>;
  parseVtt.mockReset();
  parseVtt.mockReturnValue(SEGMENTS);
  return (await import("@/lib/meetings/transcripts/microsoft")).microsoftTranscripts;
}

async function failure(p: Promise<unknown>) {
  const err = await p.then(
    () => {
      throw new Error("expected the call to fail");
    },
    (e) => e,
  );
  expect(err).toBeInstanceOf(TranscriptError);
  return err as InstanceType<typeof TranscriptError>;
}

beforeEach(() => {
  vi.stubEnv("MS_TENANT_ID", "tenant-1");
  vi.stubEnv("MS_CLIENT_ID", "client-1");
  vi.stubEnv("MS_CLIENT_SECRET", SECRET);
  vi.stubEnv("MS_GRAPH_BASE", "");
  vi.stubEnv("MS_LOGIN_BASE", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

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
    stubFetch();
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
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
    stubFetch();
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
    stubFetch();
    const err = await failure((await load()).fetch(ref, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("bad_ref");
    expect(err.provider).toBe("microsoft");
    expect(calls).toHaveLength(0);
    if (ref.trim()) expect(err.message).not.toContain(ref.trim());
  });

  it("doubles a single quote so a pasted link cannot break out of the $filter literal", async () => {
    stubFetch();
    const ref = "https://teams.microsoft.com/l/meetup-join/a'b";
    await (await load()).fetch(ref, { organizerEmail: ORGANIZER });
    expect(graphCalls()[0]!.url).toBe(
      `${GRAPH}${USER}/onlineMeetings?$filter=JoinWebUrl%20eq%20'${encodeURIComponent("https://teams.microsoft.com/l/meetup-join/a''b")}'`,
    );
  });

  it("needs an organizer", async () => {
    stubFetch();
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: "  " }));
    expect(err.kind).toBe("failed");
    expect(calls).toHaveLength(0);
  });
});

describe("request chain", () => {
  it("resolves the meeting, lists transcripts, then downloads the newest as text/vtt", async () => {
    stubFetch();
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
    stubFetch();
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(calls.filter((c) => c.url.includes("/oauth2/v2.0/token"))).toHaveLength(1);
  });

  it("only touches transcript and meeting-lookup endpoints, never recordings or media", async () => {
    stubFetch();
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    for (const c of graphCalls()) {
      expect(c.url).toMatch(/\/onlineMeetings(\?|\/[^/]+\/transcripts)/);
      expect(c.url).not.toMatch(/recording|attendee|video|audio/i);
    }
  });

  it("picks the newest transcript by createdDateTime, whatever the list order", async () => {
    stubFetch({
      list: () =>
        json({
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
    stubFetch({
      list: (c) =>
        c.url === next
          ? json({ value: [{ id: "page2-newest", createdDateTime: "2027-02-01T00:00:00Z" }] })
          : json({ value: [{ id: "page1", createdDateTime: "2027-01-01T00:00:00Z" }], "@odata.nextLink": next }),
    });
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    const gc = graphCalls();
    expect(gc.map((c) => c.url)).toEqual([LOOKUP_URL, LIST_URL, next, contentUrl("page2-newest")]);
    expect(gc[2]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("never sends the token to a nextLink outside the Graph host", async () => {
    stubFetch({
      list: () => json({ value: [{ id: "a", createdDateTime: "2027-01-01T00:00:00Z" }], "@odata.nextLink": "https://evil.example/steal" }),
    });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(calls.some((c) => c.url.startsWith("https://evil.example"))).toBe(false);
  });

  it("stops following a nextLink loop", async () => {
    const next = `${LIST_URL}?$skiptoken=LOOP`;
    stubFetch({ list: () => json({ value: [{ id: "a", createdDateTime: "2027-01-01T00:00:00Z" }], "@odata.nextLink": next }) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(graphCalls().length).toBeLessThanOrEqual(12);
  });

  it("uses national-cloud bases when configured", async () => {
    vi.stubEnv("MS_GRAPH_BASE", "https://graph.microsoft.us/");
    vi.stubEnv("MS_LOGIN_BASE", "https://login.microsoftonline.us");
    stubFetch();
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(graphCalls().every((c) => c.url.startsWith("https://graph.microsoft.us/v1.0/users/"))).toBe(true);
  });
});

describe("which transcript, and when it started", () => {
  const three = () =>
    json({
      value: [
        { id: "mon", createdDateTime: "2027-01-04T09:00:00Z" },
        { id: "wed", createdDateTime: "2027-01-06T09:05:00Z" },
        { id: "fri", createdDateTime: "2027-01-08T09:00:00Z" },
      ],
    });
  const contentId = () => graphCalls().find((c) => c.url.endsWith("/content"))!.url;

  it("reports the start of the single transcript and adds no note", async () => {
    stubFetch();
    const r = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(r.startedAt).toEqual(new Date("2027-01-10T09:00:00Z"));
    expect(r.note).toBeUndefined();
  });

  it("without `near`: the newest transcript, its start, and a note that several existed", async () => {
    stubFetch({ list: three });
    const r = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(contentId()).toBe(contentUrl("fri"));
    expect(r.startedAt).toEqual(new Date("2027-01-08T09:00:00Z"));
    expect(r.note).toBe("3 transcripts in this meeting; imported the newest.");
  });

  it("with `near`: the transcript that started closest to it, in either direction", async () => {
    stubFetch({ list: three });
    const s = await load();
    const r = await s.fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2027-01-06T08:00:00Z") });
    expect(contentId()).toBe(contentUrl("wed"));
    expect(r.startedAt).toEqual(new Date("2027-01-06T09:05:00Z"));
    expect(r.note).toBe("3 transcripts in this meeting; imported the one nearest the planned time.");

    stubFetch({ list: three });
    await s.fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2027-01-03T00:00:00Z") });
    expect(contentId()).toBe(contentUrl("mon"));
  });

  it("an older transcript wins when it is nearer than the newest", async () => {
    stubFetch({ list: three });
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2027-01-04T10:00:00Z") });
    expect(contentId()).toBe(contentUrl("mon"));
  });

  it("considers transcripts on every page", async () => {
    const next = `${LIST_URL}?$skiptoken=PAGE2`;
    stubFetch({
      list: (c) =>
        c.url === next
          ? json({ value: [{ id: "page2", createdDateTime: "2027-02-01T00:00:00Z" }] })
          : json({ value: [{ id: "page1", createdDateTime: "2027-01-01T00:00:00Z" }], "@odata.nextLink": next }),
    });
    const r = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2027-01-02T00:00:00Z") });
    expect(contentId()).toBe(contentUrl("page1"));
    expect(r.note).toContain("2 transcripts");
  });

  it("treats a null or invalid `near` as absent", async () => {
    for (const near of [null, new Date("nope")]) {
      stubFetch({ list: three });
      await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER, near });
      expect(contentId()).toBe(contentUrl("fri"));
    }
  });

  it("a transcript without a usable start: startedAt is null", async () => {
    stubFetch({ list: () => json({ value: [{ id: "x" }] }) });
    const r = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(r.startedAt).toBeNull();
    expect(r.note).toBeUndefined();
  });

  it("a transcript with a start is preferred over one without when `near` is given", async () => {
    stubFetch({ list: () => json({ value: [{ id: "unknown" }, { id: "known", createdDateTime: "2027-01-01T00:00:00Z" }] }) });
    await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2030-01-01T00:00:00Z") });
    expect(contentId()).toBe(contentUrl("known"));
  });

  it("the note carries no names, text, ids or links", async () => {
    stubFetch({ list: three });
    const r = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER, near: new Date("2027-01-06T08:00:00Z") });
    for (const value of [JOIN, "NDRiZjRi", "Jordan", "Anna", MEETING_ID, ORGANIZER, "wed"]) expect(r.note).not.toContain(value);
  });
});

describe("transcript content", () => {
  it("returns segments oldest first, keeping speaker names", async () => {
    stubFetch();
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
    stubFetch({ content: () => vtt(text) });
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
    stubFetch({
      content: () =>
        n++ === 0
          ? json({ error: { code: "Forbidden", innerError: { code: "SpeakerAttributionNotAllowed" } } }, 403)
          : new Response("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n", { status: 200 }),
    });
    const out = await (await load()).fetch(JOIN, { organizerEmail: ORGANIZER });
    expect(out.segments).toEqual(SEGMENTS);
    const contentCalls = graphCalls().filter((c) => c.url.endsWith("/content"));
    expect(contentCalls.map((c) => c.headers.accept)).toEqual(["text/vtt", "application/vnd.microsoft.graph.transcript+text"]);
  });

  it("reports forbidden if the unattributed retry is refused too", async () => {
    stubFetch({ content: () => json({ error: { innerError: { code: "SpeakerAttributionNotAllowed" } } }, 403) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("forbidden");
    expect(graphCalls().filter((c) => c.url.endsWith("/content"))).toHaveLength(2);
  });
});

describe("error mapping", () => {
  it("no meeting for that link: not_found", async () => {
    stubFetch({ lookup: () => json({ value: [] }) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_found");
    expect(err.message).toMatch(/meeting/i);
    expect(graphCalls()).toHaveLength(1);
  });

  it("no transcripts: not_found saying transcription was not started", async () => {
    stubFetch({ list: () => json({ value: [] }) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_found");
    expect(err.message).toContain("No transcript: transcription was not started in this meeting");
    expect(graphCalls()).toHaveLength(2);
  });

  it("403 on the lookup: forbidden naming the application access policy and both permissions", async () => {
    stubFetch({ lookup: () => json({ error: { code: "Forbidden", message: `no ${JOIN}` } }, 403) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("forbidden");
    expect(err.status).toBe(403);
    expect(err.message).toContain("application access policy");
    expect(err.message).toContain("OnlineMeetings.Read.All");
    expect(err.message).toContain("OnlineMeetingTranscript.Read.All");
  });

  it("403 on the transcripts: forbidden naming the application access policy", async () => {
    stubFetch({ list: () => json({}, 403) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("forbidden");
    expect(err.message).toContain("application access policy");
  });

  it("403 GraphAccessToTranscriptsDisabled: forbidden naming the tenant setting", async () => {
    stubFetch({ content: () => json({ error: { code: "Forbidden", innerError: { code: "GraphAccessToTranscriptsDisabled" } } }, 403) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("forbidden");
    expect(err.message).toContain("Graph API access to transcripts");
    expect(graphCalls().filter((c) => c.url.endsWith("/content"))).toHaveLength(1);
  });

  it("content not available yet (404): not_ready, asking to try again in a few minutes", async () => {
    stubFetch({ content: () => json({ error: { code: "NotFound" } }, 404) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_ready");
    expect(err.message).toContain("try again in a few minutes");
  });

  it("a transcript with no utterances yet: not_ready", async () => {
    stubFetch();
    const s = await load();
    parseVtt.mockReturnValue([]);
    const err = await failure(s.fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_ready");
  });

  it("404 on the lookup (unknown organizer): not_found", async () => {
    stubFetch({ lookup: () => json({ error: { code: "ResourceNotFound" } }, 404) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_found");
  });

  it("400 on the lookup: bad_ref", async () => {
    stubFetch({ lookup: () => json({ error: { code: "BadRequest" } }, 400) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("bad_ref");
  });

  it.each([429, 500, 503])("%i is failed", async (status) => {
    stubFetch({ list: () => new Response("<html>oops</html>", { status }) });
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(err.status).toBe(status);
    expect(err.message).not.toContain("html");
  });

  it("a failed token request is failed, without the secret or the response body", async () => {
    calls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ error: "invalid_client", error_description: `bad secret ${SECRET}` }, 401)),
    );
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(err.message).not.toContain(SECRET);
    expect(err.message).not.toContain("invalid_client");
  });

  it("a network failure is failed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(err.message).not.toContain("tenant-1");
  });

  it("an unreadable lookup or list response is failed", async () => {
    stubFetch({ lookup: () => new Response("not json", { status: 200 }) });
    expect((await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }))).kind).toBe("failed");
    stubFetch({ list: () => json({ value: "nope" }) });
    expect((await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }))).kind).toBe("failed");
  });

  it("a parser crash is failed and does not echo the transcript text", async () => {
    stubFetch();
    const s = await load();
    parseVtt.mockImplementation(() => {
      throw new Error(`cannot parse: ${VTT}`);
    });
    const err = await failure(s.fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(err.message).not.toContain("salary");
    expect(err.message).not.toContain("Jordan");
  });
});

describe("no leakage", () => {
  const sensitive = [SECRET, TOKEN, JOIN, "NDRiZjRi", "Jordan Candidate", "salary expectation", MEETING_ID, ORGANIZER];

  it.each([
    ["lookup 403", { lookup: () => json({ error: { message: sensitive.join(" ") } }, 403) }],
    ["list 500", { list: () => json({ error: { message: sensitive.join(" ") } }, 500) }],
    ["content 404", { content: () => new Response(sensitive.join(" "), { status: 404 }) }],
    ["content 403", { content: () => json({ error: { message: sensitive.join(" "), innerError: { code: "Nope" } } }, 403) }],
    ["lookup 400", { lookup: () => json({ error: { message: sensitive.join(" ") } }, 400) }],
  ] satisfies Array<[string, Routes]>)("%s: message carries none of the sensitive values", async (_name, routes) => {
    stubFetch(routes);
    const err = await failure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    for (const value of sensitive) expect(err.message).not.toContain(value);
  });
});
