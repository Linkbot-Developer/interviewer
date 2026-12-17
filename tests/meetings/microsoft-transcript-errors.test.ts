import { beforeEach, describe, expect, it, vi } from "vitest";
import { json, stubFetch } from "./fetch-stub";
import { SECRET, stubMicrosoftEnv, TOKEN } from "./microsoft-fixture";
import {
  graphCalls,
  JOIN,
  load,
  MEETING_ID,
  ORGANIZER,
  parseVtt,
  stubGraph,
  VTT,
  type Routes,
} from "./microsoft-transcripts-fixture";
import { transcriptFailure } from "./transcript-failure";

vi.mock("@/lib/meetings/transcripts/parse", () => ({ parseVtt: vi.fn() }));

beforeEach(stubMicrosoftEnv);

describe("error mapping", () => {
  it("no meeting for that link: not_found", async () => {
    stubGraph({ lookup: () => json(200, { value: [] }) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_found");
    expect(err.message).toMatch(/meeting/i);
    expect(graphCalls()).toHaveLength(1);
  });

  it("no transcripts: not_found saying transcription was not started", async () => {
    stubGraph({ list: () => json(200, { value: [] }) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_found");
    expect(err.message).toContain("No transcript: transcription was not started in this meeting");
    expect(graphCalls()).toHaveLength(2);
  });

  it("403 on the lookup: forbidden naming the application access policy and both permissions", async () => {
    stubGraph({ lookup: () => json(403, { error: { code: "Forbidden", message: `no ${JOIN}` } }) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("forbidden");
    expect(err.status).toBe(403);
    expect(err.message).toContain("application access policy");
    expect(err.message).toContain("OnlineMeetings.Read.All");
    expect(err.message).toContain("OnlineMeetingTranscript.Read.All");
  });

  it("403 on the transcripts: forbidden naming the application access policy", async () => {
    stubGraph({ list: () => json(403, {}) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("forbidden");
    expect(err.message).toContain("application access policy");
  });

  it("403 GraphAccessToTranscriptsDisabled: forbidden naming the tenant setting", async () => {
    stubGraph({ content: () => json(403, { error: { code: "Forbidden", innerError: { code: "GraphAccessToTranscriptsDisabled" } } }) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("forbidden");
    expect(err.message).toContain("Graph API access to transcripts");
    expect(graphCalls().filter((c) => c.url.endsWith("/content"))).toHaveLength(1);
  });

  it("content not available yet (404): not_ready, asking to try again in a few minutes", async () => {
    stubGraph({ content: () => json(404, { error: { code: "NotFound" } }) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_ready");
    expect(err.message).toContain("try again in a few minutes");
  });

  it("a transcript with no utterances yet: not_ready", async () => {
    stubGraph();
    const s = await load();
    parseVtt.mockReturnValue([]);
    const err = await transcriptFailure(s.fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_ready");
  });

  it("404 on the lookup (unknown organizer): not_found", async () => {
    stubGraph({ lookup: () => json(404, { error: { code: "ResourceNotFound" } }) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("not_found");
  });

  it("400 on the lookup: bad_ref", async () => {
    stubGraph({ lookup: () => json(400, { error: { code: "BadRequest" } }) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("bad_ref");
  });

  it.each([429, 500, 503])("%i is failed", async (status) => {
    stubGraph({ list: () => new Response("<html>oops</html>", { status }) });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(err.status).toBe(status);
    expect(err.message).not.toContain("html");
  });

  it("a failed token request is failed, without the secret or the response body", async () => {
    stubFetch(() => json(401, { error: "invalid_client", error_description: `bad secret ${SECRET}` }));
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(err.message).not.toContain(SECRET);
    expect(err.message).not.toContain("invalid_client");
  });

  it("a network failure is failed", async () => {
    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(err.message).not.toContain("tenant-1");
  });

  it("an unreadable lookup or list response is failed", async () => {
    stubGraph({ lookup: () => new Response("not json", { status: 200 }) });
    expect((await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }))).kind).toBe("failed");
    stubGraph({ list: () => json(200, { value: "nope" }) });
    expect((await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }))).kind).toBe("failed");
  });

  it("a parser crash is failed and does not echo the transcript text", async () => {
    stubGraph();
    const s = await load();
    parseVtt.mockImplementation(() => {
      throw new Error(`cannot parse: ${VTT}`);
    });
    const err = await transcriptFailure(s.fetch(JOIN, { organizerEmail: ORGANIZER }));
    expect(err.kind).toBe("failed");
    expect(err.message).not.toContain("salary");
    expect(err.message).not.toContain("Jordan");
  });
});

describe("no leakage", () => {
  const sensitive = [SECRET, TOKEN, JOIN, "NDRiZjRi", "Jordan Candidate", "salary expectation", MEETING_ID, ORGANIZER];

  it.each([
    ["lookup 403", { lookup: () => json(403, { error: { message: sensitive.join(" ") } }) }],
    ["list 500", { list: () => json(500, { error: { message: sensitive.join(" ") } }) }],
    ["content 404", { content: () => new Response(sensitive.join(" "), { status: 404 }) }],
    ["content 403", { content: () => json(403, { error: { message: sensitive.join(" "), innerError: { code: "Nope" } } }) }],
    ["lookup 400", { lookup: () => json(400, { error: { message: sensitive.join(" ") } }) }],
  ] satisfies Array<[string, Routes]>)("%s: message carries none of the sensitive values", async (_name, routes) => {
    stubGraph(routes);
    const err = await transcriptFailure((await load()).fetch(JOIN, { organizerEmail: ORGANIZER }));
    for (const value of sensitive) expect(err.message).not.toContain(value);
  });
});
