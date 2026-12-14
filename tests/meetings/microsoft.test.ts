import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleInput, ScheduledEvent } from "@/lib/meetings/types";

const SECRET = "s3cr3t-client-value";
const TOKEN = "tok-abc.def.ghi";
const JOIN_URL = "https://interviews.example.com/i/private-token-123";

const input: ScheduleInput = {
  title: "Interview: Senior Accountant",
  description: `Join your interview: ${JOIN_URL}`,
  joinUrl: JOIN_URL,
  start: new Date("2027-01-10T09:00:00Z"),
  end: new Date("2027-01-10T09:45:00Z"),
  timeZone: "Asia/Singapore",
  candidate: { name: "Sam Candidate", email: "sam@example.com" },
  organizerEmail: "recruiter+north@agency.example.com",
  idempotencyKey: "invite-42",
};

const event: ScheduledEvent = { provider: "microsoft", eventId: "AAMk=-id/1", calendarId: input.organizerEmail };
const MAILBOX = "recruiter%2Bnorth%40agency.example.com";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Responder = (call: Call) => Response;

let calls: Call[];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function tokenResponse(): Response {
  return json({ access_token: TOKEN, expires_in: 3599, token_type: "Bearer" });
}

/** Stubs fetch; token requests are answered automatically unless `onToken` is given. */
function stubFetch(onGraph: Responder, onToken: Responder = () => tokenResponse()) {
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
      return call.url.includes("/oauth2/v2.0/token") ? onToken(call) : onGraph(call);
    }),
  );
}

const graphCalls = () => calls.filter((c) => !c.url.includes("/oauth2/v2.0/token"));
const tokenCalls = () => calls.filter((c) => c.url.includes("/oauth2/v2.0/token"));

// Reloaded with the adapter, so `instanceof` matches the class the adapter throws.
let CalendarError: typeof import("@/lib/meetings/types").CalendarError;

async function load() {
  vi.resetModules(); // fresh token cache per test
  ({ CalendarError } = await import("@/lib/meetings/types"));
  return (await import("@/lib/meetings/microsoft")).microsoftCalendar;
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
    stubFetch(() => json({ id: "evt-1" }, 201));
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
    stubFetch(() => json({ id: "evt-1" }, 201));
    await (await load()).schedule(input);

    expect(tokenCalls()[0]!.url).toBe("https://login.microsoftonline.us/tenant-1/oauth2/v2.0/token");
    expect(new URLSearchParams(tokenCalls()[0]!.body).get("scope")).toBe("https://graph.microsoft.us/.default");
    expect(graphCalls()[0]!.url).toBe(`https://graph.microsoft.us/v1.0/users/${MAILBOX}/events`);
  });

  it("caches the token across calls", async () => {
    stubFetch(() => json({ id: "evt-1" }, 201));
    const a = await load();
    await a.schedule(input);
    await a.schedule({ ...input, idempotencyKey: "invite-43" });
    expect(tokenCalls()).toHaveLength(1);
    expect(graphCalls()).toHaveLength(2);
  });

  it("fetches a new token and retries once when Graph answers 401", async () => {
    let n = 0;
    stubFetch(() => (n++ === 0 ? json({ error: { code: "InvalidAuthenticationToken" } }, 401) : json({ id: "evt-1" }, 201)));
    const res = await (await load()).schedule(input);
    expect(res.eventId).toBe("evt-1");
    expect(tokenCalls()).toHaveLength(2);
    expect(graphCalls()).toHaveLength(2);
  });

  it("maps a failed token request to a CalendarError without leaking the secret or the response body", async () => {
    stubFetch(
      () => json({}),
      () => json({ error: "invalid_client", error_description: `AADSTS7000215: Invalid client secret ${SECRET}` }, 401),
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
    stubFetch(() => json({}));
    const err = await (await load()).schedule(input).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.message).toContain("MS_CLIENT_SECRET");
    expect(calls).toHaveLength(0);
  });
});

describe("schedule()", () => {
  it("POSTs the event to the organizer's mailbox with the documented body", async () => {
    stubFetch(() => json({ id: "AAMk-event-1" }, 201));
    const res = await (await load()).schedule(input);

    expect(res).toEqual({ provider: "microsoft", eventId: "AAMk-event-1", calendarId: input.organizerEmail });

    const c = graphCalls()[0]!;
    expect(c.method).toBe("POST");
    expect(c.url).toBe(`https://graph.microsoft.com/v1.0/users/${MAILBOX}/events`);
    expect(c.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(c.headers["content-type"]).toContain("application/json");

    const body = JSON.parse(c.body!);
    expect(body).toMatchObject({
      subject: "Interview: Senior Accountant",
      body: { contentType: "text", content: input.description },
      start: { dateTime: "2027-01-10T09:00:00", timeZone: "UTC" },
      end: { dateTime: "2027-01-10T09:45:00", timeZone: "UTC" },
      location: { displayName: "Online interview (link in the invitation)" },
      attendees: [{ emailAddress: { address: "sam@example.com", name: "Sam Candidate" }, type: "required" }],
      isOnlineMeeting: false,
      allowNewTimeProposals: false,
    });
    expect(body.onlineMeetingProvider).toBeUndefined();
  });

  it("sends a GUID-shaped transactionId derived from the idempotency key, stable across retries", async () => {
    stubFetch(() => json({ id: "evt-1" }, 201));
    const a = await load();
    await a.schedule(input);
    await a.schedule(input);
    await a.schedule({ ...input, idempotencyKey: "invite-99" });

    const ids = graphCalls().map((c) => JSON.parse(c.body!).transactionId as string) as [string, string, string];
    expect(ids[0]).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
    expect(ids[0]).not.toContain("invite-42");
  });

  it("converts local-offset dates to UTC wall time", async () => {
    stubFetch(() => json({ id: "evt-1" }, 201));
    await (await load()).schedule({ ...input, start: new Date("2027-03-01T17:30:00+08:00"), end: new Date("2027-03-01T18:15:00+08:00") });
    const body = JSON.parse(graphCalls()[0]!.body!);
    expect(body.start).toEqual({ dateTime: "2027-03-01T09:30:00", timeZone: "UTC" });
    expect(body.end).toEqual({ dateTime: "2027-03-01T10:15:00", timeZone: "UTC" });
  });

  it("rejects an invalid or empty time range before calling Graph", async () => {
    stubFetch(() => json({ id: "evt-1" }, 201));
    const a = await load();
    await expect(a.schedule({ ...input, end: input.start })).rejects.toBeInstanceOf(CalendarError);
    await expect(a.schedule({ ...input, start: new Date("nope") })).rejects.toBeInstanceOf(CalendarError);
    expect(calls).toHaveLength(0);
  });

  it("maps a Graph error to a CalendarError that leaks neither the secret, the token nor the link", async () => {
    stubFetch(() =>
      json(
        { error: { code: "ErrorInvalidUser", message: `Bad ${SECRET} ${TOKEN} ${JOIN_URL} sam@example.com` } },
        404,
      ),
    );
    const err = await (await load()).schedule(input).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.provider).toBe("microsoft");
    expect(err.status).toBe(404);
    expect(err.code).toBe("ErrorInvalidUser");
    for (const secret of [SECRET, TOKEN, JOIN_URL, "private-token-123", "sam@example.com"]) {
      expect(err.message).not.toContain(secret);
      expect(String(err.code)).not.toContain(secret);
    }
  });

  it("maps a 403 to a permission message and ignores a non-code-shaped provider code", async () => {
    stubFetch(() => json({ error: { code: `Access denied for ${JOIN_URL}`, message: "x" } }, 403));
    const err = await (await load()).schedule(input).catch((e) => e);
    expect(err.status).toBe(403);
    expect(err.message).toMatch(/permission|access/i);
    expect(err.code).toBeUndefined();
  });

  it("fails when Graph answers 201 without an event id", async () => {
    stubFetch(() => json({}, 201));
    await expect((await load()).schedule(input)).rejects.toBeInstanceOf(CalendarError);
  });

  it("survives a non-JSON error body", async () => {
    stubFetch(() => new Response("<html>bad gateway</html>", { status: 502 }));
    const err = await (await load()).schedule(input).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.status).toBe(502);
    expect(err.message).not.toContain("html");
  });
});

describe("update()", () => {
  it("PATCHes subject, body, start and end on the stored event", async () => {
    stubFetch(() => json({ id: event.eventId }, 200));
    const newInput = {
      ...input,
      description: "New link: https://interviews.example.com/i/another",
      start: new Date("2027-01-11T10:00:00Z"),
      end: new Date("2027-01-11T10:45:00Z"),
    };
    await (await load()).update(event, newInput);

    const c = graphCalls()[0]!;
    expect(c.method).toBe("PATCH");
    expect(c.url).toBe(`https://graph.microsoft.com/v1.0/users/${MAILBOX}/events/${encodeURIComponent(event.eventId)}`);
    expect(c.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(c.body!)).toEqual({
      subject: "Interview: Senior Accountant",
      body: { contentType: "text", content: newInput.description },
      start: { dateTime: "2027-01-11T10:00:00", timeZone: "UTC" },
      end: { dateTime: "2027-01-11T10:45:00", timeZone: "UTC" },
    });
  });

  it("maps a provider error without leaking the link", async () => {
    stubFetch(() => json({ error: { code: "ErrorItemNotFound", message: JOIN_URL } }, 404));
    const err = await (await load()).update(event, input).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.status).toBe(404);
    expect(err.message).not.toContain(JOIN_URL);
  });
});

describe("cancel()", () => {
  it("POSTs to the cancel action with a short comment", async () => {
    stubFetch(() => new Response(null, { status: 202 }));
    await (await load()).cancel(event);

    const c = graphCalls()[0]!;
    expect(c.method).toBe("POST");
    expect(c.url).toBe(`https://graph.microsoft.com/v1.0/users/${MAILBOX}/events/${encodeURIComponent(event.eventId)}/cancel`);
    expect(c.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(c.body!)).toEqual({ comment: "Interview cancelled." });
  });

  it("succeeds when the event is already gone (404)", async () => {
    stubFetch(() => json({ error: { code: "ErrorItemNotFound" } }, 404));
    await expect((await load()).cancel(event)).resolves.toBeUndefined();
  });

  it("surfaces other failures as CalendarError", async () => {
    stubFetch(() => json({ error: { code: "ErrorAccessDenied", message: SECRET } }, 403));
    const err = await (await load()).cancel(event).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.status).toBe(403);
    expect(err.message).not.toContain(SECRET);
  });
});

describe("network failures", () => {
  it("become a CalendarError (via callProvider) without leaking the URL", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const err = await (await load()).schedule(input).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.message).not.toContain("tenant-1");
  });
});
