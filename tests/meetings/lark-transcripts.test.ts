import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptError as TranscriptErrorClass, TranscriptSource } from "@/lib/meetings/transcript-types";

const APP_ID = "cli_test_app";
const APP_SECRET = "app-secret-do-not-leak";
const TOKEN = "t-tenant-token-do-not-leak";
const MINUTE = "obcnq3b9jl72l83w4f149w9c";
const MEETING = "6911188411932033028";
const SPEECH = "CONFIDENTIAL-SPEECH";
const BASE = "https://open.larksuite.com";
const MINUTES_LINK = `https://agency.larksuite.com/minutes/${MINUTE}`;
const OPTS = { organizerEmail: "recruiter@agency.example" };

// Cues are out of order on purpose: the source must hand them back oldest first.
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

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
let calls: Call[];
let TranscriptError: typeof TranscriptErrorClass;
let source: TranscriptSource;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const file = (text: string) => new Response(text, { status: 200, headers: { "content-type": "application/octet-stream" } });

const TOKEN_PATH = "POST /open-apis/auth/v3/tenant_access_token/internal";
const RECORDING_PATH = `GET /open-apis/vc/v1/meetings/${MEETING}/recording`;
const TRANSCRIPT_PATH = `GET /open-apis/minutes/v1/minutes/${MINUTE}/transcript`;
const MEETING_PATH = `GET /open-apis/vc/v1/meetings/${MEETING}`;
const STARTED = "2026-12-20T02:00:00.000Z";

/** Replies per "METHOD /path" (no query); an unrouted call fails the test. */
function stubFetch(overrides: Record<string, (call: Call) => Response> = {}) {
  const table: Record<string, (call: Call) => Response> = {
    [TOKEN_PATH]: () => json(200, { code: 0, msg: "ok", tenant_access_token: TOKEN, expire: 7200 }),
    [RECORDING_PATH]: () => json(200, { code: 0, msg: "success", data: { recording: { url: `https://www.larksuite.com//minutes/${MINUTE}`, duration: "30000" } } }),
    [TRANSCRIPT_PATH]: () => file(SRT),
    [MEETING_PATH]: () => json(200, { code: 0, msg: "success", data: { meeting: { id: MEETING, start_time: String(Date.parse(STARTED) / 1000), end_time: "1797733800" } } }),
    ...overrides,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call: Call = {
        url,
        method: init.method ?? "GET",
        headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>)),
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const handler = table[`${call.method} ${new URL(url).pathname}`];
      if (!handler) throw new Error(`unrouted fetch: ${call.method} ${new URL(url).pathname}`);
      return handler(call);
    }),
  );
}

beforeEach(async () => {
  calls = [];
  vi.resetModules(); // the token cache lives in the calendar module
  vi.stubEnv("LARK_APP_ID", APP_ID);
  vi.stubEnv("LARK_APP_SECRET", APP_SECRET);
  vi.stubEnv("LARK_API_BASE", "");
  ({ larkTranscripts: source } = await import("@/lib/meetings/transcripts/lark"));
  ({ TranscriptError } = await import("@/lib/meetings/transcript-types"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function failure(p: Promise<unknown>): Promise<TranscriptErrorClass> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(TranscriptError);
  return e as TranscriptErrorClass;
}

function expectNoLeak(e: Error, ...also: string[]) {
  for (const secret of [APP_SECRET, TOKEN, SPEECH, "Dewi", "Rina", MINUTE, MEETING, "Bearer", ...also]) expect(e.message).not.toContain(secret);
}

const paths = () => calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);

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
    stubFetch();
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
    stubFetch();
    const { segments } = await source.fetch(ref, OPTS);
    expect(segments).toHaveLength(2);
    expect(paths()).toEqual([TOKEN_PATH, TRANSCRIPT_PATH]);
  });

  it("a meeting ID is first turned into the minute token through the recording, and its start time is read last", async () => {
    stubFetch();
    await source.fetch(MEETING, OPTS);
    expect(paths()).toEqual([TOKEN_PATH, RECORDING_PATH, TRANSCRIPT_PATH, MEETING_PATH]);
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
    stubFetch();
    const e = await failure(source.fetch(ref, OPTS));
    expect(e.kind).toBe("bad_ref");
    expect(e.provider).toBe("lark");
    expect(calls).toHaveLength(0);
    if (ref.trim()) expect(e.message).not.toContain(ref.trim());
  });

  it("tells the recruiter to paste the Minutes link when given a meeting number", async () => {
    stubFetch();
    const e = await failure(source.fetch("123 456 789", OPTS));
    expect(e.message).toContain("9-digit meeting number");
    expect(e.message).toContain("Minutes link");
  });
});

describe("request chain", () => {
  it("sends exactly the documented requests, in order, with the tenant token, and nothing else", async () => {
    stubFetch();
    await source.fetch(MEETING, OPTS);

    const [token, recording, transcript, meeting] = calls as [Call, Call, Call, Call];
    expect(calls).toHaveLength(4);

    expect(token.method).toBe("POST");
    expect(token.url).toBe(`${BASE}/open-apis/auth/v3/tenant_access_token/internal`);
    expect(token.body).toEqual({ app_id: APP_ID, app_secret: APP_SECRET });

    expect(recording.method).toBe("GET");
    expect(recording.url).toBe(`${BASE}/open-apis/vc/v1/meetings/${MEETING}/recording`);
    expect(recording.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(recording.body).toBeUndefined();

    expect(transcript.method).toBe("GET");
    expect(transcript.url).toBe(`${BASE}/open-apis/minutes/v1/minutes/${MINUTE}/transcript?need_speaker=true&need_timestamp=true&file_format=srt`);
    expect(transcript.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(transcript.body).toBeUndefined();

    expect(meeting.method).toBe("GET");
    expect(meeting.url).toBe(`${BASE}/open-apis/vc/v1/meetings/${MEETING}`);
    expect(meeting.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(meeting.body).toBeUndefined();
  });

  it("asks only for the transcript of a Minutes link (no recording lookup)", async () => {
    stubFetch();
    await source.fetch(MINUTES_LINK, OPTS);
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/open-apis/auth/v3/tenant_access_token/internal`,
      `${BASE}/open-apis/minutes/v1/minutes/${MINUTE}/transcript?need_speaker=true&need_timestamp=true&file_format=srt`,
    ]);
  });

  it("talks to LARK_API_BASE (Feishu tenants)", async () => {
    vi.stubEnv("LARK_API_BASE", "https://open.feishu.cn/");
    stubFetch();
    await source.fetch(MEETING, OPTS);
    expect(calls).toHaveLength(4);
    for (const c of calls) expect(c.url.startsWith("https://open.feishu.cn/open-apis/")).toBe(true);
  });

  it("reuses the token on the next fetch", async () => {
    stubFetch();
    await source.fetch(MINUTES_LINK, OPTS);
    await source.fetch(MINUTES_LINK, OPTS);
    expect(paths().filter((p) => p === TOKEN_PATH)).toHaveLength(1);
  });
});

describe("result", () => {
  it("has segments oldest first with the speaker names Lark gave", async () => {
    stubFetch();
    const { segments } = await source.fetch(MINUTES_LINK, OPTS);
    expect(segments).toEqual([
      { speaker: "Rina Tan", startMs: 1000, endMs: 5000, text: "Tell me about your experience." },
      { speaker: "Dewi Lestari", startMs: 7000, endMs: 10000, text: `I led the month-end close. ${SPEECH}` },
    ]);
  });

  it("reports the meeting's start time for a meeting ID", async () => {
    stubFetch();
    const result = await source.fetch(MEETING, OPTS);
    expect(result.startedAt).toEqual(new Date(STARTED));
    expect(result.segments).toHaveLength(2);
    expect(result.note).toBeUndefined();
  });

  it("reports no start time for a Minutes link, which Lark documents no start for, and asks nothing more", async () => {
    stubFetch();
    const result = await source.fetch(MINUTES_LINK, OPTS);
    expect(result.startedAt).toBeNull();
    expect(result.note).toBeUndefined();
    expect(paths()).not.toContain(MEETING_PATH);
  });

  it("returns the one session a ref names whatever `near` says, with no note", async () => {
    stubFetch();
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
    stubFetch({ [MEETING_PATH]: reply });
    const result = await source.fetch(MEETING, OPTS);
    expect(result.startedAt).toBeNull();
    expect(result.segments).toHaveLength(2);
  });

  it("does not look up the start of a meeting whose transcript failed", async () => {
    stubFetch({ [TRANSCRIPT_PATH]: () => json(400, { code: 2091003, msg: "not ready" }) });
    await failure(source.fetch(MEETING, OPTS));
    expect(paths()).not.toContain(MEETING_PATH);
  });

  it("fails with a plain message when the file has no speech", async () => {
    stubFetch({ [TRANSCRIPT_PATH]: () => file("nothing to see here") });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("failed");
    expect(e.message).toBe("Lark's transcript has no speech in it.");
  });
});

describe("failures", () => {
  it("maps 'minute not ready' (HTTP 400, 2091003) to not_ready with a retry hint", async () => {
    stubFetch({ [TRANSCRIPT_PATH]: () => json(400, { code: 2091003, msg: `not ready ${SPEECH}` }) });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("not_ready");
    expect(e.status).toBe(400);
    expect(e.message).toBe("Lark is still producing the transcript. Try again in a few minutes.");
    expectNoLeak(e);
  });

  it("maps a Lark error envelope sent with HTTP 200 the same way", async () => {
    stubFetch({ [TRANSCRIPT_PATH]: () => json(200, { code: 2091003, msg: "minute not ready" }) });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("not_ready");
  });

  it("maps 'record processing' (124002) on the recording lookup to not_ready", async () => {
    stubFetch({ [RECORDING_PATH]: () => json(400, { code: 124002, msg: "record processing" }) });
    const e = await failure(source.fetch(MEETING, OPTS));
    expect(e.kind).toBe("not_ready");
    expect(e.message).toContain("Try again in a few minutes");
    expect(paths()).not.toContain(TRANSCRIPT_PATH);
  });

  it("maps 'permission deny' (HTTP 403, 2091005) to forbidden and names the permission in plain words", async () => {
    stubFetch({ [TRANSCRIPT_PATH]: () => json(403, { code: 2091005, msg: `permission deny ${SPEECH}` }) });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("forbidden");
    expect(e.message).toContain("Export Minutes transcript");
    expect(e.message).toContain("minutes:minutes.transcript:export");
    expectNoLeak(e);
  });

  it("maps 'no permission' (HTTP 403, 121005) on the recording lookup to forbidden", async () => {
    stubFetch({ [RECORDING_PATH]: () => json(403, { code: 121005, msg: "no permission" }) });
    const e = await failure(source.fetch(MEETING, OPTS));
    expect(e.kind).toBe("forbidden");
    expect(e.message).toContain("vc:record:readonly");
  });

  it("says the meeting has no cloud recording when Lark has none (121004)", async () => {
    stubFetch({ [RECORDING_PATH]: () => json(404, { code: 121004, msg: "data not exist" }) });
    const e = await failure(source.fetch(MEETING, OPTS));
    expect(e.kind).toBe("not_found");
    expect(e.message).toBe("The meeting has no cloud recording, so Lark made no Minutes.");
    expect(paths()).not.toContain(TRANSCRIPT_PATH);
  });

  it("says the same when the recording answer carries no Minutes link", async () => {
    stubFetch({ [RECORDING_PATH]: () => json(200, { code: 0, data: { recording: { url: "https://www.larksuite.com/somewhere/else" } } }) });
    const e = await failure(source.fetch(MEETING, OPTS));
    expect(e.kind).toBe("not_found");
    expect(e.message).toBe("The meeting has no cloud recording, so Lark made no Minutes.");
  });

  it.each([
    ["the meeting does not exist (122002)", RECORDING_PATH, () => json(404, { code: 122002, msg: "meeting not exist" }), MEETING, "Lark has no meeting with that ID."],
    ["the Minutes do not exist (2091002)", TRANSCRIPT_PATH, () => json(404, { code: 2091002, msg: "resource not found" }), MINUTES_LINK, "Lark has no Minutes for that link."],
    ["the Minutes were deleted (2091004)", TRANSCRIPT_PATH, () => json(400, { code: 2091004, msg: "resource deleted" }), MINUTES_LINK, "That Minutes recording was deleted in Lark."],
  ])("is not_found when %s", async (_name, route, reply, ref, message) => {
    stubFetch({ [route]: reply });
    const e = await failure(source.fetch(ref, OPTS));
    expect(e.kind).toBe("not_found");
    expect(e.message).toBe(message);
  });

  it("is bad_ref when Lark rejects the parameters (2091001)", async () => {
    stubFetch({ [TRANSCRIPT_PATH]: () => json(400, { code: 2091001, msg: "param is invalid" }) });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("bad_ref");
  });

  it.each([
    ["a server error (500, 2091006)", () => json(500, { code: 2091006, msg: `internal ${SPEECH}` }), "Lark could not export the transcript."],
    ["rate limiting (429)", () => json(429, { code: 99991400, msg: "too many" }), "Lark is limiting requests right now. Try again in a minute."],
    ["an unreadable error page", () => new Response(`<html>${SPEECH}</html>`, { status: 502 }), "Lark could not export the transcript."],
  ])("is failed on %s, without echoing the body", async (_name, reply, message) => {
    stubFetch({ [TRANSCRIPT_PATH]: reply });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("failed");
    expect(e.message).toBe(message);
    expectNoLeak(e);
  });

  it("is failed, without the secret, when Lark rejects the app credentials", async () => {
    stubFetch({ [TOKEN_PATH]: () => json(400, { code: 10003, msg: `invalid ${APP_SECRET}` }) });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("failed");
    expect(e.message).toBe("Lark could not sign in with the app credentials.");
    expectNoLeak(e);
    expect(calls).toHaveLength(1);
  });

  it("is failed, without the cause text, when Lark cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error(`connect ECONNREFUSED ${APP_SECRET} ${MINUTE}`);
      }),
    );
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("failed");
    expect(e.message).toBe("Could not reach Lark. Try again in a few minutes.");
    expectNoLeak(e);
  });
});
