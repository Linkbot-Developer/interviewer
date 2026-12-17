import { beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "./fetch-stub";
import { CalendarError, calls, graphCalls, input, load, MAILBOX, stubGraph, tokenCalls } from "./microsoft-calendar-fixture";
import { SECRET, stubMicrosoftEnv } from "./microsoft-fixture";

beforeEach(stubMicrosoftEnv);

describe("microsoftCalendar identity", () => {
  it("identifies itself", async () => {
    const a = await load();
    expect(a.provider).toBe("microsoft");
    expect(a.label).toBe("Outlook / Microsoft 365 Calendar");
  });
});

describe("missing()", () => {
  it("is empty when all three required variables are set", async () => {
    expect((await load()).missing()).toEqual([]);
  });

  it("lists exactly the unset required variables, never values", async () => {
    vi.stubEnv("MS_CLIENT_ID", "");
    vi.stubEnv("MS_CLIENT_SECRET", "   ");
    const m = (await load()).missing();
    expect(m).toEqual(["MS_CLIENT_ID", "MS_CLIENT_SECRET"]);
    expect(JSON.stringify(m)).not.toContain("tenant-1");
  });

  it("does not require the optional base URLs", async () => {
    expect((await load()).missing()).toEqual([]);
  });

  it("reads the environment at call time, not at import", async () => {
    const a = await load();
    vi.stubEnv("MS_TENANT_ID", "");
    expect(a.missing()).toEqual(["MS_TENANT_ID"]);
  });
});

describe("token", () => {
  it("requests a client-credentials token with the Graph .default scope", async () => {
    stubGraph(() => json(201, { id: "evt-1" }));
    await (await load()).schedule(input);

    const t = tokenCalls()[0]!;
    expect(t.method).toBe("POST");
    expect(t.url).toBe("https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token");
    expect(t.headers["content-type"]).toContain("application/x-www-form-urlencoded");
    const form = new URLSearchParams(t.body);
    expect(form.get("grant_type")).toBe("client_credentials");
    expect(form.get("client_id")).toBe("client-1");
    expect(form.get("client_secret")).toBe(SECRET);
    expect(form.get("scope")).toBe("https://graph.microsoft.com/.default");
  });

  it("uses national-cloud bases when configured", async () => {
    vi.stubEnv("MS_GRAPH_BASE", "https://graph.microsoft.us/");
    vi.stubEnv("MS_LOGIN_BASE", "https://login.microsoftonline.us");
    stubGraph(() => json(201, { id: "evt-1" }));
    await (await load()).schedule(input);

    expect(tokenCalls()[0]!.url).toBe("https://login.microsoftonline.us/tenant-1/oauth2/v2.0/token");
    expect(new URLSearchParams(tokenCalls()[0]!.body).get("scope")).toBe("https://graph.microsoft.us/.default");
    expect(graphCalls()[0]!.url).toBe(`https://graph.microsoft.us/v1.0/users/${MAILBOX}/events`);
  });

  it("caches the token across calls", async () => {
    stubGraph(() => json(201, { id: "evt-1" }));
    const a = await load();
    await a.schedule(input);
    await a.schedule({ ...input, idempotencyKey: "invite-43" });
    expect(tokenCalls()).toHaveLength(1);
    expect(graphCalls()).toHaveLength(2);
  });

  it("fetches a new token and retries once when Graph answers 401", async () => {
    let n = 0;
    stubGraph(() => (n++ === 0 ? json(401, { error: { code: "InvalidAuthenticationToken" } }) : json(201, { id: "evt-1" })));
    const res = await (await load()).schedule(input);
    expect(res.eventId).toBe("evt-1");
    expect(tokenCalls()).toHaveLength(2);
    expect(graphCalls()).toHaveLength(2);
  });

  it("maps a failed token request to a CalendarError without leaking the secret or the response body", async () => {
    stubGraph(
      () => json(200, {}),
      () => json(401, { error: "invalid_client", error_description: `AADSTS7000215: Invalid client secret ${SECRET}` }),
    );
    const err = await (await load()).schedule(input).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.provider).toBe("microsoft");
    expect(err.status).toBe(401);
    expect(err.code).toBe("invalid_client");
    expect(err.message).not.toContain(SECRET);
    expect(err.message).not.toContain("AADSTS");
    expect(graphCalls()).toHaveLength(0);
  });

  it("fails without any network call when credentials are missing", async () => {
    vi.stubEnv("MS_CLIENT_SECRET", "");
    stubGraph(() => json(200, {}));
    const err = await (await load()).schedule(input).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.message).toContain("MS_CLIENT_SECRET");
    expect(calls).toHaveLength(0);
  });
});
