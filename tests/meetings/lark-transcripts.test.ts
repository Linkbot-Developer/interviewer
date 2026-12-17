import { beforeEach, describe, expect, it, vi } from "vitest";
import { json, type Call } from "./fetch-stub";
import { APP_ID, APP_SECRET, BASE, bodyJson, calls, TOKEN, TOKEN_ROUTE } from "./lark-fixture";
import { file, loadLarkTranscripts, MEETING, MEETING_ROUTE, MINUTE, MINUTES_LINK, OPTS, RECORDING_ROUTE, routes, source, SPEECH, STARTED, stubMinutes, TRANSCRIPT_ROUTE } from "./lark-transcripts-fixture";
import { transcriptFailure as failure } from "./transcript-failure";

beforeEach(loadLarkTranscripts);

describe("source", () => {
  it("identifies itself", () => {
    expect(source.provider).toBe("lark");
    expect(source.label).toBe("Lark Meetings (Minutes)");
    expect(source.refHint).toBe("Minutes link or meeting ID");
  });

  it("missing() lists exactly the unset required variables, never values", () => {
    vi.stubEnv("LARK_APP_ID", "");
    vi.stubEnv("LARK_APP_SECRET", "");
    expect(source.missing()).toEqual(["LARK_APP_ID", "LARK_APP_SECRET"]);
    vi.stubEnv("LARK_APP_ID", APP_ID);
    expect(source.missing()).toEqual(["LARK_APP_SECRET"]);
    vi.stubEnv("LARK_APP_SECRET", APP_SECRET);
    expect(source.missing()).toEqual([]);
  });

  it("fails with not_configured, naming the variables but not calling Lark, when credentials are missing", async () => {
    vi.stubEnv("LARK_APP_SECRET", "");
    stubMinutes();
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("not_configured");
    expect(e.message).toContain("LARK_APP_SECRET");
    expect(e.message).not.toContain(APP_ID);
    expect(calls).toHaveLength(0);
  });
});

describe("accepted references", () => {
  it.each([
    ["a Minutes link", MINUTES_LINK],
    ["a Feishu Minutes link", `https://abc.feishu.cn/minutes/${MINUTE}`],
    ["a link with a query, a fragment and a trailing slash", `https://agency.larksuite.com/minutes/${MINUTE}/?from=share#top`],
    ["a link with a doubled slash, as in recording URLs", `https://www.larksuite.com//minutes/${MINUTE}`],
    ["a link with spaces around it", `  ${MINUTES_LINK}\n`],
  ])("%s goes straight to the transcript", async (_name, ref) => {
    stubMinutes();
    const { segments } = await source.fetch(ref, OPTS);
    expect(segments).toHaveLength(2);
    expect(routes()).toEqual([TOKEN_ROUTE, TRANSCRIPT_ROUTE]);
  });

  it("a meeting ID is first turned into the minute token through the recording, and its start time is read last", async () => {
    stubMinutes();
    await source.fetch(MEETING, OPTS);
    expect(routes()).toEqual([TOKEN_ROUTE, RECORDING_ROUTE, TRANSCRIPT_ROUTE, MEETING_ROUTE]);
  });
});

describe("rejected references", () => {
  it.each([
    ["a 9-digit meeting number", "123456789"],
    ["a meeting number written with spaces", "123 456 789"],
    ["a meeting number written with dashes", "123-456-789"],
    ["an in-between number of digits", "123456789012"],
    ["words", "see the notes"],
    ["nothing", "   "],
    ["a link on another host", `https://evil.example.com/minutes/${MINUTE}`],
    ["a link on a look-alike host", `https://agency.larksuite.com.evil.example/minutes/${MINUTE}`],
    ["a plain http link", `http://agency.larksuite.com/minutes/${MINUTE}`],
    ["a Lark link that is not Minutes", `https://agency.larksuite.com/docs/${MINUTE}`],
    ["a Minutes link with a short token", "https://agency.larksuite.com/minutes/short"],
    ["a Minutes link with a long token", `https://agency.larksuite.com/minutes/${MINUTE}x`],
    ["a bare minute token", MINUTE],
  ])("%s is bad_ref, with no request to Lark and no echo of the input", async (_name, ref) => {
    stubMinutes();
    const e = await failure(source.fetch(ref, OPTS));
    expect(e.kind).toBe("bad_ref");
    expect(e.provider).toBe("lark");
    expect(calls).toHaveLength(0);
    if (ref.trim()) expect(e.message).not.toContain(ref.trim());
  });

  it("tells the recruiter to paste the Minutes link when given a meeting number", async () => {
    stubMinutes();
    const e = await failure(source.fetch("123 456 789", OPTS));
    expect(e.message).toContain("9-digit meeting number");
    expect(e.message).toContain("Minutes link");
  });
});

describe("request chain", () => {
  it("sends exactly the documented requests, in order, with the tenant token, and nothing else", async () => {
    stubMinutes();
    await source.fetch(MEETING, OPTS);

    const [token, recording, transcript, meeting] = calls as [Call, Call, Call, Call];
    expect(calls).toHaveLength(4);

    expect(token.method).toBe("POST");
    expect(token.url).toBe(`${BASE}/open-apis/auth/v3/tenant_access_token/internal`);
    expect(bodyJson(token)).toEqual({ app_id: APP_ID, app_secret: APP_SECRET });

    expect(recording.method).toBe("GET");
    expect(recording.url).toBe(`${BASE}/open-apis/vc/v1/meetings/${MEETING}/recording`);
    expect(recording.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(recording.body).toBeUndefined();

    expect(transcript.method).toBe("GET");
    expect(transcript.url).toBe(`${BASE}/open-apis/minutes/v1/minutes/${MINUTE}/transcript?need_speaker=true&need_timestamp=true&file_format=srt`);
    expect(transcript.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(transcript.body).toBeUndefined();

    expect(meeting.method).toBe("GET");
    expect(meeting.url).toBe(`${BASE}/open-apis/vc/v1/meetings/${MEETING}`);
    expect(meeting.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(meeting.body).toBeUndefined();
  });

  it("asks only for the transcript of a Minutes link (no recording lookup)", async () => {
    stubMinutes();
    await source.fetch(MINUTES_LINK, OPTS);
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/open-apis/auth/v3/tenant_access_token/internal`,
      `${BASE}/open-apis/minutes/v1/minutes/${MINUTE}/transcript?need_speaker=true&need_timestamp=true&file_format=srt`,
    ]);
  });

  it("talks to LARK_API_BASE (Feishu tenants)", async () => {
    vi.stubEnv("LARK_API_BASE", "https://open.feishu.cn/");
    stubMinutes();
    await source.fetch(MEETING, OPTS);
    expect(calls).toHaveLength(4);
    for (const c of calls) expect(c.url.startsWith("https://open.feishu.cn/open-apis/")).toBe(true);
  });

  it("reuses the token on the next fetch", async () => {
    stubMinutes();
    await source.fetch(MINUTES_LINK, OPTS);
    await source.fetch(MINUTES_LINK, OPTS);
    expect(routes().filter((p) => p === TOKEN_ROUTE)).toHaveLength(1);
  });
});

describe("result", () => {
  it("has segments oldest first with the speaker names Lark gave", async () => {
    stubMinutes();
    const { segments } = await source.fetch(MINUTES_LINK, OPTS);
    expect(segments).toEqual([
      { speaker: "Rina Tan", startMs: 1000, endMs: 5000, text: "Tell me about your experience." },
      { speaker: "Dewi Lestari", startMs: 7000, endMs: 10000, text: `I led the month-end close. ${SPEECH}` },
    ]);
  });

  it("reports the meeting's start time for a meeting ID", async () => {
    stubMinutes();
    const result = await source.fetch(MEETING, OPTS);
    expect(result.startedAt).toEqual(new Date(STARTED));
    expect(result.segments).toHaveLength(2);
    expect(result.note).toBeUndefined();
  });

  it("reports no start time for a Minutes link, which Lark documents no start for, and asks nothing more", async () => {
    stubMinutes();
    const result = await source.fetch(MINUTES_LINK, OPTS);
    expect(result.startedAt).toBeNull();
    expect(result.note).toBeUndefined();
    expect(routes()).not.toContain(MEETING_ROUTE);
  });

  it("returns the one session a ref names whatever `near` says, with no note", async () => {
    stubMinutes();
    const far = await source.fetch(MEETING, { ...OPTS, near: new Date("2030-01-01T00:00:00Z") });
    const close = await source.fetch(MEETING, { ...OPTS, near: new Date(STARTED) });
    const none = await source.fetch(MEETING, { ...OPTS, near: null });
    expect(far).toEqual(close);
    expect(close).toEqual(none);
    expect(far.startedAt).toEqual(new Date(STARTED));
    expect(far.note).toBeUndefined();
  });

  it.each([
    ["Lark refuses the lookup (403)", () => json(403, { code: 99991672, msg: `no scope ${SPEECH}` })],
    ["the meeting is older than 90 days (404)", () => json(404, { code: 122002, msg: "meeting not exist" })],
    ["Lark sends an error envelope with HTTP 200", () => json(200, { code: 121005, msg: "no permission" })],
    ["the answer has no start time", () => json(200, { code: 0, data: { meeting: { id: MEETING } } })],
    ["the start time is not a number", () => json(200, { code: 0, data: { meeting: { start_time: "soon" } } })],
    ["the answer is not JSON", () => new Response("<html></html>", { status: 502 })],
  ])("still returns the transcript, with an unknown start, when %s", async (_name, reply) => {
    stubMinutes({ [MEETING_ROUTE]: reply });
    const result = await source.fetch(MEETING, OPTS);
    expect(result.startedAt).toBeNull();
    expect(result.segments).toHaveLength(2);
  });

  it("does not look up the start of a meeting whose transcript failed", async () => {
    stubMinutes({ [TRANSCRIPT_ROUTE]: () => json(400, { code: 2091003, msg: "not ready" }) });
    await failure(source.fetch(MEETING, OPTS));
    expect(routes()).not.toContain(MEETING_ROUTE);
  });

  it("fails with a plain message when the file has no speech", async () => {
    stubMinutes({ [TRANSCRIPT_ROUTE]: () => file("nothing to see here") });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("failed");
    expect(e.message).toBe("Lark's transcript has no speech in it.");
  });
});
