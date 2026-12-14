import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptError as TranscriptErrorClass } from "@/lib/meetings/transcript-types";

const SA_EMAIL = "interviewer@project.iam.gserviceaccount.com";
const ORGANIZER = "recruiter@agency.example";
const CODE = "abc-mnop-xyz";
const REF = `https://meet.google.com/${CODE}?authuser=1`;
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const API = "https://meet.googleapis.com/v2";
const REC = "conferenceRecords/rec1";
const TRANSCRIPT = `${REC}/transcripts/tr1`;
const RECORDS_URL = `${API}/conferenceRecords?filter=space.meeting_code%20%3D%20%22${CODE}%22&pageSize=100`;
const TRANSCRIPTS_URL = `${API}/${REC}/transcripts?pageSize=100`;
const ENTRIES_URL = `${API}/${TRANSCRIPT}/entries?pageSize=100`;
const PARTICIPANTS_URL = `${API}/${REC}/participants?pageSize=250`;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
let calls: Call[];
let routes: Record<string, () => Response>;
let TranscriptError: typeof TranscriptErrorClass;

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? "GET", headers: { ...((init.headers ?? {}) as Record<string, string>) }, body: init.body ? init.body.toString() : "" });
      if (url === TOKEN_URL && !routes[TOKEN_URL]) return json(200, { access_token: "token-1", expires_in: 3599 });
      const route = routes[url];
      if (!route) throw new Error(`unexpected request ${url}`);
      return route();
    }),
  );
}

// Fresh modules per test: empty token cache, and the TranscriptError class the source throws is the one captured here.
async function load() {
  vi.resetModules();
  ({ TranscriptError } = await import("@/lib/meetings/transcript-types"));
  return (await import("@/lib/meetings/transcripts/google")).googleTranscripts;
}

const record = (name: string, startTime: string) => ({ name, startTime });
const readyRoutes = (extra: Record<string, () => Response> = {}) => {
  routes = {
    [RECORDS_URL]: () => json(200, { conferenceRecords: [record(REC, "2027-01-10T02:00:00Z")] }),
    [TRANSCRIPTS_URL]: () => json(200, { transcripts: [{ name: TRANSCRIPT, state: "FILE_GENERATED", startTime: "2027-01-10T02:00:05Z" }] }),
    [ENTRIES_URL]: () => json(200, { transcriptEntries: [] }),
    [PARTICIPANTS_URL]: () => json(200, { participants: [] }),
    ...extra,
  };
};
const meetCalls = () => calls.filter((c) => c.url.startsWith(API));
const caught = async (promise: Promise<unknown>) => (await promise.then(() => undefined, (e: unknown) => e)) as InstanceType<typeof TranscriptErrorClass>;

beforeEach(() => {
  calls = [];
  routes = {};
  vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL", SA_EMAIL);
  vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", PEM);
  stubFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("googleTranscripts identity", () => {
  it("is labelled for recruiters and reports missing variables by name", async () => {
    const source = await load();
    expect(source.provider).toBe("google");
    expect(source.label).toBe("Google Meet");
    expect(source.refHint).toBe("Meet link or meeting code");
    expect(source.missing()).toEqual([]);
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL", "");
    expect((await load()).missing()).toEqual(["GOOGLE_SERVICE_ACCOUNT_EMAIL"]);
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", " ");
    expect((await load()).missing()).toEqual(["GOOGLE_SERVICE_ACCOUNT_EMAIL", "GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY"]);
  });
});

describe("ref parsing", () => {
  it.each([
    [`https://meet.google.com/${CODE}`],
    [`https://meet.google.com/${CODE}?authuser=1&pli=1`],
    [`https://meet.google.com/${CODE}/`],
    [`  https://MEET.google.com/${CODE.toUpperCase()}  `],
    [CODE],
    [CODE.toUpperCase()],
  ])("accepts %s and queries by the lower-case code", async (ref) => {
    readyRoutes();
    await (await load()).fetch(ref, { organizerEmail: ORGANIZER });
    expect(meetCalls()[0]?.url).toBe(RECORDS_URL);
  });

  it.each([
    [""],
    ["   "],
    ["hello"],
    ["abc-mnop"],
    ["abc_mnop_xyz"],
    ["abc-mnop-xyz-qrs"],
    ["abc-mnop-123"],
    [`http://meet.google.com/${CODE}`],
    [`https://meet.google.com.evil.example/${CODE}`],
    [`https://evil.example/${CODE}`],
    [`https://meet.google.com/lookup/${CODE}`],
    ["https://meet.google.com/"],
    ["https://meet.google.com/new"],
    ["ftp://meet.google.com/abc-mnop-xyz"],
    [`abc-mnop-xyz"%20OR%20space.name%20=%20"x`],
  ])("rejects %j as bad_ref without any request", async (ref) => {
    readyRoutes();
    const error = await caught((await load()).fetch(ref, { organizerEmail: ORGANIZER }));
    expect(error).toBeInstanceOf(TranscriptError);
    expect(error.kind).toBe("bad_ref");
    expect(error.message).not.toContain("evil");
    expect(calls).toHaveLength(0);
  });
});

describe("request chain", () => {
  it("asks the Meet REST API, in order, as the organizer with the read-only scope, and nothing else", async () => {
    readyRoutes({
      [ENTRIES_URL]: () => json(200, { transcriptEntries: [{ participant: `${REC}/participants/p1`, text: "Hello", startTime: "2027-01-10T02:00:10Z", endTime: "2027-01-10T02:00:12Z" }] }),
    });
    await (await load()).fetch(REF, { organizerEmail: ORGANIZER });

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${TOKEN_URL}`,
      `GET ${RECORDS_URL}`,
      `GET ${TRANSCRIPTS_URL}`,
      `GET ${ENTRIES_URL}`,
      `GET ${PARTICIPANTS_URL}`,
    ]);
    expect(meetCalls().every((c) => c.headers.authorization === "Bearer token-1" && c.body === "")).toBe(true);

    const assertion = new URLSearchParams(calls[0]!.body).get("assertion")!;
    expect(JSON.parse(Buffer.from(assertion.split(".")[1]!, "base64url").toString())).toMatchObject({
      iss: SA_EMAIL,
      sub: ORGANIZER,
      scope: "https://www.googleapis.com/auth/meetings.space.readonly",
    });
    // Text only: no recording, Drive or media download is ever requested.
    for (const { url } of calls) expect(url).not.toMatch(/recordings|drive|alt=media|smartNotes|exportUri/i);
  });

  it("picks the newest conference record and the newest transcript session", async () => {
    const newerRec = "conferenceRecords/rec2";
    const newerTranscript = `${newerRec}/transcripts/tr9`;
    readyRoutes({
      [RECORDS_URL]: () => json(200, { conferenceRecords: [record(REC, "2027-01-10T02:00:00Z"), record(newerRec, "2027-01-12T02:00:00Z")] }),
      [`${API}/${newerRec}/transcripts?pageSize=100`]: () =>
        json(200, {
          transcripts: [
            { name: `${newerRec}/transcripts/tr8`, state: "FILE_GENERATED", startTime: "2027-01-12T02:01:00Z" },
            { name: newerTranscript, state: "FILE_GENERATED", startTime: "2027-01-12T02:30:00Z" },
          ],
        }),
      [`${API}/${newerTranscript}/entries?pageSize=100`]: () => json(200, { transcriptEntries: [{ participant: "p", text: "Second round", startTime: "2027-01-12T02:31:00Z" }] }),
      [`${API}/${newerRec}/participants?pageSize=250`]: () => json(200, { participants: [] }),
    });
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER });
    expect(result.segments).toEqual([{ speaker: "Speaker 1", startMs: 31 * 60_000, text: "Second round" }]);
    expect(result.startedAt).toEqual(new Date("2027-01-12T02:00:00Z"));
    expect(result.note).toBe("2 conferences used this meeting code; imported the newest. 2 transcripts in this conference; imported the newest.");
  });

  it("follows page tokens on transcripts, entries and participants", async () => {
    const t2 = `${REC}/transcripts/tr2`;
    readyRoutes({
      [TRANSCRIPTS_URL]: () => json(200, { transcripts: [{ name: TRANSCRIPT, state: "FILE_GENERATED", startTime: "2027-01-10T02:00:05Z" }], nextPageToken: "t/2" }),
      [`${TRANSCRIPTS_URL}&pageToken=t%2F2`]: () => json(200, { transcripts: [{ name: t2, state: "FILE_GENERATED", startTime: "2027-01-10T02:20:00Z" }] }),
      [`${API}/${t2}/entries?pageSize=100`]: () =>
        json(200, { transcriptEntries: [{ participant: `${REC}/participants/p1`, text: "one", startTime: "2027-01-10T02:20:01Z" }], nextPageToken: "e2" }),
      [`${API}/${t2}/entries?pageSize=100&pageToken=e2`]: () =>
        json(200, { transcriptEntries: [{ participant: `${REC}/participants/p2`, text: "two", startTime: "2027-01-10T02:20:09Z" }] }),
      [PARTICIPANTS_URL]: () => json(200, { participants: [{ name: `${REC}/participants/p1`, signedinUser: { user: "users/1", displayName: "Rina Recruiter" } }], nextPageToken: "p2" }),
      [`${PARTICIPANTS_URL}&pageToken=p2`]: () => json(200, { participants: [{ name: `${REC}/participants/p2`, anonymousUser: { displayName: "Dewi" } }] }),
    });
    const { segments } = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER });
    expect(segments.map((s) => [s.speaker, s.text])).toEqual([
      ["Rina Recruiter", "one"],
      ["Dewi", "two"],
    ]);
    expect(meetCalls()).toHaveLength(7);
  });

  it("reuses one token for the whole chain", async () => {
    readyRoutes();
    await (await load()).fetch(CODE, { organizerEmail: ORGANIZER });
    expect(calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(1);
  });
});

describe("segments", () => {
  it("returns oldest first, relative to the conference start, with speaker names for every kind of participant", async () => {
    readyRoutes({
      [ENTRIES_URL]: () =>
        json(200, {
          transcriptEntries: [
            { participant: `${REC}/participants/phone`, text: "  Yes, I can.  ", startTime: "2027-01-10T02:01:30.500Z", endTime: "2027-01-10T02:01:33Z" },
            { participant: `${REC}/participants/rec`, text: "Tell me about yourself.", startTime: "2027-01-10T02:00:10Z", endTime: "2027-01-10T02:00:14Z" },
            { participant: `${REC}/participants/ghost`, text: "Who is this?", startTime: "2027-01-10T02:00:40Z" },
            { participant: `${REC}/participants/anon`, text: "I worked at Acme.", startTime: "2027-01-10T02:00:20Z", endTime: "2027-01-10T02:00:29Z" },
            { participant: `${REC}/participants/ghost`, text: "Hello again", startTime: "2027-01-10T02:00:50Z" },
            { participant: `${REC}/participants/rec`, text: "   ", startTime: "2027-01-10T02:00:55Z" },
          ],
        }),
      [PARTICIPANTS_URL]: () =>
        json(200, {
          participants: [
            { name: `${REC}/participants/rec`, signedinUser: { user: "users/1", displayName: "Rina Recruiter" } },
            { name: `${REC}/participants/anon`, anonymousUser: { displayName: "Dewi Lestari" } },
            { name: `${REC}/participants/phone`, phoneUser: { displayName: "+65 •••• 1234" } },
          ],
        }),
    });
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER });
    expect(result.startedAt).toEqual(new Date("2027-01-10T02:00:00Z"));
    expect(result.note).toBeUndefined();
    expect(result.segments).toEqual([
      { speaker: "Rina Recruiter", startMs: 10_000, endMs: 14_000, text: "Tell me about yourself." },
      { speaker: "Dewi Lestari", startMs: 20_000, endMs: 29_000, text: "I worked at Acme." },
      { speaker: "Speaker 1", startMs: 40_000, text: "Who is this?" },
      { speaker: "Speaker 1", startMs: 50_000, text: "Hello again" },
      { speaker: "+65 •••• 1234", startMs: 90_500, endMs: 93_000, text: "Yes, I can." },
    ]);
  });

  it("returns an empty list for a transcript without speech and skips the participants request", async () => {
    readyRoutes();
    expect(await (await load()).fetch(CODE, { organizerEmail: ORGANIZER })).toEqual({ segments: [], startedAt: new Date("2027-01-10T02:00:00Z") });
    expect(meetCalls().map((c) => c.url)).not.toContain(PARTICIPANTS_URL);
  });
});

describe("choosing among several conferences and transcripts", () => {
  const recName = (n: number) => `conferenceRecords/rec${n}`;
  const trName = (n: number, t: number) => `${recName(n)}/transcripts/tr${t}`;
  const starts: Record<number, string> = { 1: "2027-01-10T02:00:00Z", 2: "2027-01-12T02:00:00Z", 3: "2027-01-14T02:00:00Z" };

  /** Conference records rec1..rec3, each with one finished transcript whose only line is "line from recN". */
  const manyRecords = (extra: Record<string, () => Response> = {}) => {
    readyRoutes({
      [RECORDS_URL]: () => json(200, { conferenceRecords: [3, 1, 2].map((n) => record(recName(n), starts[n]!)) }),
      ...Object.fromEntries(
        [1, 2, 3].flatMap((n) => [
          [`${API}/${recName(n)}/transcripts?pageSize=100`, () => json(200, { transcripts: [{ name: trName(n, 1), state: "FILE_GENERATED", startTime: starts[n]! }] })],
          [`${API}/${trName(n, 1)}/entries?pageSize=100`, () => json(200, { transcriptEntries: [{ participant: "p", text: `line from rec${n}`, startTime: starts[n]! }] })],
          [`${API}/${recName(n)}/participants?pageSize=250`, () => json(200, { participants: [] })],
        ]),
      ),
      ...extra,
    });
  };
  const textOf = (r: { segments: { text: string }[] }) => r.segments.map((s) => s.text);

  it("takes the conference closest to `near` and reports its start", async () => {
    manyRecords();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near: new Date("2027-01-11T20:00:00Z") });
    expect(textOf(result)).toEqual(["line from rec2"]);
    expect(result.startedAt).toEqual(new Date(starts[2]!));
    expect(result.note).toBe("3 conferences used this meeting code; imported the one nearest the planned time.");
  });

  it("can pick an older conference than the newest when it is the nearer one", async () => {
    manyRecords();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near: new Date("2027-01-10T03:00:00Z") });
    expect(textOf(result)).toEqual(["line from rec1"]);
    expect(result.startedAt).toEqual(new Date(starts[1]!));
  });

  it.each([[undefined], [null], [new Date(Number.NaN)]])("takes the newest conference without a usable `near` (%s)", async (near) => {
    manyRecords();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near });
    expect(textOf(result)).toEqual(["line from rec3"]);
    expect(result.startedAt).toEqual(new Date(starts[3]!));
    expect(result.note).toBe("3 conferences used this meeting code; imported the newest.");
  });

  it("breaks an exact tie in favour of the later conference", async () => {
    manyRecords();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near: new Date("2027-01-11T02:00:00Z") });
    expect(textOf(result)).toEqual(["line from rec2"]);
  });

  it("takes the transcript session closest to `near` within the chosen conference and notes it", async () => {
    const early = trName(1, 1);
    const late = trName(1, 2);
    readyRoutes({
      [TRANSCRIPTS_URL]: () =>
        json(200, {
          transcripts: [
            { name: early, state: "FILE_GENERATED", startTime: "2027-01-10T02:00:00Z" },
            { name: late, state: "FILE_GENERATED", startTime: "2027-01-10T02:40:00Z" },
          ],
        }),
      [`${API}/${early}/entries?pageSize=100`]: () => json(200, { transcriptEntries: [{ participant: "p", text: "first part", startTime: "2027-01-10T02:00:30Z" }] }),
      [`${API}/${late}/entries?pageSize=100`]: () => json(200, { transcriptEntries: [{ participant: "p", text: "after restart", startTime: "2027-01-10T02:40:30Z" }] }),
    });
    const near = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near: new Date("2027-01-10T02:05:00Z") });
    expect(textOf(near)).toEqual(["first part"]);
    expect(near.note).toBe("2 transcripts in this conference; imported the one nearest the planned time.");
    expect(near.startedAt).toEqual(new Date("2027-01-10T02:00:00Z"));

    const newest = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER });
    expect(textOf(newest)).toEqual(["after restart"]);
    expect(newest.note).toBe("2 transcripts in this conference; imported the newest.");
  });

  it("sets no note when there is exactly one conference and one transcript", async () => {
    readyRoutes();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER, near: new Date("2027-01-10T02:00:00Z") });
    expect(result).not.toHaveProperty("note");
    expect(result.startedAt).toBeInstanceOf(Date);
  });

  it("keeps names, the code and transcript text out of the note", async () => {
    manyRecords();
    const result = await (await load()).fetch(CODE, { organizerEmail: ORGANIZER });
    expect(result.note).not.toMatch(/abc|rec\d|line from|conferenceRecords/);
  });
});

describe("states and errors", () => {
  it("not_found when no conference exists for the code", async () => {
    readyRoutes({ [RECORDS_URL]: () => json(200, {}) });
    const error = await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error).toBeInstanceOf(TranscriptError);
    expect(error).toMatchObject({ kind: "not_found", provider: "google" });
    expect(error.message).not.toContain(CODE);
  });

  it("not_found when transcription was off", async () => {
    readyRoutes({ [TRANSCRIPTS_URL]: () => json(200, {}) });
    const error = await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error.kind).toBe("not_found");
    expect(error.message).toBe("No transcript: transcription was not turned on in this meeting.");
    expect(meetCalls()).toHaveLength(2);
  });

  it.each(["STARTED", "ENDED"])("not_ready while the newest transcript is %s", async (state) => {
    readyRoutes({ [TRANSCRIPTS_URL]: () => json(200, { transcripts: [{ name: TRANSCRIPT, state, startTime: "2027-01-10T02:00:05Z" }] }) });
    const error = await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error.kind).toBe("not_ready");
    expect(error.message).toMatch(/try again in a few minutes/i);
    expect(meetCalls().map((c) => c.url)).not.toContain(ENTRIES_URL);
  });

  it("failed on a transcript state it does not know", async () => {
    readyRoutes({ [TRANSCRIPTS_URL]: () => json(200, { transcripts: [{ name: TRANSCRIPT, state: "STATE_UNSPECIFIED", startTime: "2027-01-10T02:00:05Z" }] }) });
    expect((await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }))).kind).toBe("failed");
  });

  it("forbidden (naming the permission) when Meet refuses the recruiter", async () => {
    readyRoutes({ [RECORDS_URL]: () => json(403, { error: { code: 403, status: "PERMISSION_DENIED", message: `no access to ${CODE} for Dewi` } }) });
    const error = await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error).toMatchObject({ kind: "forbidden", provider: "google", status: 403 });
    expect(error.message).toContain("meetings.space.readonly");
    expect(error.message).toMatch(/organizer or a participant/);
    expect(error.message).not.toContain("Dewi");
  });

  it("forbidden without any Meet request when domain-wide delegation is not granted", async () => {
    readyRoutes({ [TOKEN_URL]: () => json(401, { error: "unauthorized_client", error_description: `leak ${PEM}` }) });
    const error = await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error.kind).toBe("forbidden");
    expect(error.message).not.toContain("BEGIN PRIVATE KEY");
    expect(meetCalls()).toHaveLength(0);
  });

  it("retries once with a fresh token after a 401 from Meet, then reports forbidden if it persists", async () => {
    readyRoutes({ [RECORDS_URL]: () => json(401, { error: { code: 401 } }) });
    const error = await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error.kind).toBe("forbidden");
    expect(calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(2);
    expect(meetCalls()).toHaveLength(2);
  });

  it("failed (busy) on rate limits and 429, failed on 5xx and on a malformed answer", async () => {
    const cases: [Response, RegExp][] = [
      [json(403, { error: { code: 403, errors: [{ reason: "rateLimitExceeded" }] } }), /busy/],
      [json(429, { error: { code: 429 } }), /busy/],
      [json(503, { error: { code: 503 } }), /unavailable/],
      [json(200, { conferenceRecords: [{ name: "not-a-record", startTime: "never" }] }), /unexpected answer/],
    ];
    for (const [response, message] of cases) {
      readyRoutes({ [RECORDS_URL]: () => response.clone() });
      const error = await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
      expect(error.kind).toBe("failed");
      expect(error.message).toMatch(message);
    }
  });

  it("failed on a network error, without the link or the code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError(`fetch failed for ${REF}`))));
    const error = await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error.kind).toBe("failed");
    expect(error.message).not.toContain(CODE);
  });

  it("not_configured without any request when credentials are missing", async () => {
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", "");
    const error = await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error.kind).toBe("not_configured");
    expect(calls).toHaveLength(0);
  });

  it("never puts transcript text, names, the ref, tokens or keys in any error message", async () => {
    const secrets = ["Confidential salary 90000", "Dewi Lestari", CODE, "token-1", "BEGIN PRIVATE KEY", SA_EMAIL];
    const body = { error: { code: 500, message: secrets.join(" "), errors: [{ reason: secrets.join(" ") }] } };
    for (const status of [400, 403, 404, 500]) {
      readyRoutes({
        [ENTRIES_URL]: () => json(status, body),
        [TRANSCRIPTS_URL]: () => json(200, { transcripts: [{ name: TRANSCRIPT, state: "FILE_GENERATED", startTime: "2027-01-10T02:00:05Z" }] }),
      });
      const error = await caught((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
      expect(error).toBeInstanceOf(TranscriptError);
      for (const secret of secrets) expect(error.message).not.toContain(secret);
    }
  });
});
