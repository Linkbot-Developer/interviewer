import { beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "./fetch-stub";
import { ORGANIZER, PEM, SA_EMAIL, TOKEN_URL } from "./google-fixture";
import { API, calls, CODE, ENTRIES_URL, load, meetCalls, PARTICIPANTS_URL, readyRoutes, REC, record, RECORDS_URL, REF, resetMeet, TRANSCRIPT, TRANSCRIPTS_URL } from "./google-transcripts-fixture";
import { transcriptFailure as failure } from "./transcript-failure";

beforeEach(resetMeet);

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
    const error = await failure((await load()).fetch(ref, { organizerEmail: ORGANIZER }));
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
    expect(meetCalls().every((c) => c.headers.authorization === "Bearer token-1" && c.body === undefined)).toBe(true);

    const assertion = new URLSearchParams(calls[0]!.body).get("assertion")!;
    expect(JSON.parse(Buffer.from(assertion.split(".")[1]!, "base64url").toString())).toMatchObject({
      iss: SA_EMAIL,
      sub: ORGANIZER,
      scope: "https://www.googleapis.com/auth/meetings.space.readonly",
    });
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

describe("states and errors", () => {
  it("not_found when no conference exists for the code", async () => {
    readyRoutes({ [RECORDS_URL]: () => json(200, {}) });
    const error = await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error).toMatchObject({ kind: "not_found", provider: "google" });
    expect(error.message).not.toContain(CODE);
  });

  it("not_found when transcription was off", async () => {
    readyRoutes({ [TRANSCRIPTS_URL]: () => json(200, {}) });
    const error = await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error.kind).toBe("not_found");
    expect(error.message).toBe("No transcript: transcription was not turned on in this meeting.");
    expect(meetCalls()).toHaveLength(2);
  });

  it.each(["STARTED", "ENDED"])("not_ready while the newest transcript is %s", async (state) => {
    readyRoutes({ [TRANSCRIPTS_URL]: () => json(200, { transcripts: [{ name: TRANSCRIPT, state, startTime: "2027-01-10T02:00:05Z" }] }) });
    const error = await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error.kind).toBe("not_ready");
    expect(error.message).toMatch(/try again in a few minutes/i);
    expect(meetCalls().map((c) => c.url)).not.toContain(ENTRIES_URL);
  });

  it("failed on a transcript state it does not know", async () => {
    readyRoutes({ [TRANSCRIPTS_URL]: () => json(200, { transcripts: [{ name: TRANSCRIPT, state: "STATE_UNSPECIFIED", startTime: "2027-01-10T02:00:05Z" }] }) });
    expect((await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }))).kind).toBe("failed");
  });

  it("forbidden (naming the permission) when Meet refuses the recruiter", async () => {
    readyRoutes({ [RECORDS_URL]: () => json(403, { error: { code: 403, status: "PERMISSION_DENIED", message: `no access to ${CODE} for Dewi` } }) });
    const error = await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error).toMatchObject({ kind: "forbidden", provider: "google", status: 403 });
    expect(error.message).toContain("meetings.space.readonly");
    expect(error.message).toMatch(/organizer or a participant/);
    expect(error.message).not.toContain("Dewi");
  });

  it("forbidden without any Meet request when domain-wide delegation is not granted", async () => {
    readyRoutes({ [TOKEN_URL]: () => json(401, { error: "unauthorized_client", error_description: `leak ${PEM}` }) });
    const error = await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error.kind).toBe("forbidden");
    expect(error.message).not.toContain("BEGIN PRIVATE KEY");
    expect(meetCalls()).toHaveLength(0);
  });

  it("retries once with a fresh token after a 401 from Meet, then reports forbidden if it persists", async () => {
    readyRoutes({ [RECORDS_URL]: () => json(401, { error: { code: 401 } }) });
    const error = await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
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
      const error = await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
      expect(error.kind).toBe("failed");
      expect(error.message).toMatch(message);
    }
  });

  it("failed on a network error, without the link or the code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError(`fetch failed for ${REF}`))));
    const error = await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
    expect(error.kind).toBe("failed");
    expect(error.message).not.toContain(CODE);
  });

  it("not_configured without any request when credentials are missing", async () => {
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", "");
    const error = await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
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
      const error = await failure((await load()).fetch(REF, { organizerEmail: ORGANIZER }));
      for (const secret of secrets) expect(error.message).not.toContain(secret);
    }
  });
});
