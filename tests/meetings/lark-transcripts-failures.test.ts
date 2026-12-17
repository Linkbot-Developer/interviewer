import { beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "./fetch-stub";
import { APP_SECRET, calls, TOKEN_ROUTE } from "./lark-fixture";
import { expectNoLeak, loadLarkTranscripts, MEETING, MINUTE, MINUTES_LINK, OPTS, RECORDING_ROUTE, routes, source, SPEECH, stubMinutes, TRANSCRIPT_ROUTE } from "./lark-transcripts-fixture";
import { transcriptFailure as failure } from "./transcript-failure";

beforeEach(loadLarkTranscripts);

describe("failures", () => {
  it("maps 'minute not ready' (HTTP 400, 2091003) to not_ready with a retry hint", async () => {
    stubMinutes({ [TRANSCRIPT_ROUTE]: () => json(400, { code: 2091003, msg: `not ready ${SPEECH}` }) });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("not_ready");
    expect(e.status).toBe(400);
    expect(e.message).toBe("Lark is still producing the transcript. Try again in a few minutes.");
    expectNoLeak(e);
  });

  it("maps a Lark error envelope sent with HTTP 200 the same way", async () => {
    stubMinutes({ [TRANSCRIPT_ROUTE]: () => json(200, { code: 2091003, msg: "minute not ready" }) });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("not_ready");
  });

  it("maps 'record processing' (124002) on the recording lookup to not_ready", async () => {
    stubMinutes({ [RECORDING_ROUTE]: () => json(400, { code: 124002, msg: "record processing" }) });
    const e = await failure(source.fetch(MEETING, OPTS));
    expect(e.kind).toBe("not_ready");
    expect(e.message).toContain("Try again in a few minutes");
    expect(routes()).not.toContain(TRANSCRIPT_ROUTE);
  });

  it("maps 'permission deny' (HTTP 403, 2091005) to forbidden and names the permission in plain words", async () => {
    stubMinutes({ [TRANSCRIPT_ROUTE]: () => json(403, { code: 2091005, msg: `permission deny ${SPEECH}` }) });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("forbidden");
    expect(e.message).toContain("Export Minutes transcript");
    expect(e.message).toContain("minutes:minutes.transcript:export");
    expectNoLeak(e);
  });

  it("maps 'no permission' (HTTP 403, 121005) on the recording lookup to forbidden", async () => {
    stubMinutes({ [RECORDING_ROUTE]: () => json(403, { code: 121005, msg: "no permission" }) });
    const e = await failure(source.fetch(MEETING, OPTS));
    expect(e.kind).toBe("forbidden");
    expect(e.message).toContain("vc:record:readonly");
  });

  it("says the meeting has no cloud recording when Lark has none (121004)", async () => {
    stubMinutes({ [RECORDING_ROUTE]: () => json(404, { code: 121004, msg: "data not exist" }) });
    const e = await failure(source.fetch(MEETING, OPTS));
    expect(e.kind).toBe("not_found");
    expect(e.message).toBe("The meeting has no cloud recording, so Lark made no Minutes.");
    expect(routes()).not.toContain(TRANSCRIPT_ROUTE);
  });

  it("says the same when the recording answer carries no Minutes link", async () => {
    stubMinutes({ [RECORDING_ROUTE]: () => json(200, { code: 0, data: { recording: { url: "https://www.larksuite.com/somewhere/else" } } }) });
    const e = await failure(source.fetch(MEETING, OPTS));
    expect(e.kind).toBe("not_found");
    expect(e.message).toBe("The meeting has no cloud recording, so Lark made no Minutes.");
  });

  it.each([
    ["the meeting does not exist (122002)", RECORDING_ROUTE, () => json(404, { code: 122002, msg: "meeting not exist" }), MEETING, "Lark has no meeting with that ID."],
    ["the Minutes do not exist (2091002)", TRANSCRIPT_ROUTE, () => json(404, { code: 2091002, msg: "resource not found" }), MINUTES_LINK, "Lark has no Minutes for that link."],
    ["the Minutes were deleted (2091004)", TRANSCRIPT_ROUTE, () => json(400, { code: 2091004, msg: "resource deleted" }), MINUTES_LINK, "That Minutes recording was deleted in Lark."],
  ])("is not_found when %s", async (_name, route, reply, ref, message) => {
    stubMinutes({ [route]: reply });
    const e = await failure(source.fetch(ref, OPTS));
    expect(e.kind).toBe("not_found");
    expect(e.message).toBe(message);
  });

  it("is bad_ref when Lark rejects the parameters (2091001)", async () => {
    stubMinutes({ [TRANSCRIPT_ROUTE]: () => json(400, { code: 2091001, msg: "param is invalid" }) });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("bad_ref");
  });

  it.each([
    ["a server error (500, 2091006)", () => json(500, { code: 2091006, msg: `internal ${SPEECH}` }), "Lark could not export the transcript."],
    ["rate limiting (429)", () => json(429, { code: 99991400, msg: "too many" }), "Lark is limiting requests right now. Try again in a minute."],
    ["an unreadable error page", () => new Response(`<html>${SPEECH}</html>`, { status: 502 }), "Lark could not export the transcript."],
  ])("is failed on %s, without echoing the body", async (_name, reply, message) => {
    stubMinutes({ [TRANSCRIPT_ROUTE]: reply });
    const e = await failure(source.fetch(MINUTES_LINK, OPTS));
    expect(e.kind).toBe("failed");
    expect(e.message).toBe(message);
    expectNoLeak(e);
  });

  it("is failed, without the secret, when Lark rejects the app credentials", async () => {
    stubMinutes({ [TOKEN_ROUTE]: () => json(400, { code: 10003, msg: `invalid ${APP_SECRET}` }) });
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
