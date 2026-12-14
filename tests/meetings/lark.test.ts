import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarAdapter, CalendarError as CalendarErrorClass, ScheduleInput, ScheduledEvent } from "@/lib/meetings/types";

const APP_ID = "cli_test_app";
const APP_SECRET = "app-secret-do-not-leak";
const TOKEN = "t-tenant-token-do-not-leak";
const JOIN_URL = "https://app.example.com/i/secret-token-123";
const JOIN_URL_WITH_QUERY = "https://app.example.com/i/secret-token-123?lang=id";
const CALENDAR = "larksuite.com_abc123@group.calendar.larksuite.com";
const CALENDAR_ENC = "larksuite.com_abc123%40group.calendar.larksuite.com";
const BASE = "https://open.larksuite.com";
const EVENT = "evt-0001_0";

const input: ScheduleInput = {
  title: "Interview: Senior Accountant",
  description: `Your private interview link: ${JOIN_URL}`,
  joinUrl: JOIN_URL,
  joinLabel: "Join the AI interview",
  start: new Date("2026-12-20T02:00:00Z"),
  end: new Date("2026-12-20T02:30:00Z"),
  timeZone: "Asia/Singapore",
  candidate: { name: "Dewi Lestari", email: "dewi@example.com" },
  organizerEmail: "recruiter@agency.example",
  idempotencyKey: "invite-42",
};
const stored: ScheduledEvent = { provider: "lark", eventId: EVENT, calendarId: CALENDAR };

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
let calls: Call[];
let CalendarError: typeof CalendarErrorClass;
let lark: CalendarAdapter;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ok = (data: unknown = {}) => json(200, { code: 0, msg: "success", data });

const routes = {
  token: () => json(200, { code: 0, msg: "ok", tenant_access_token: TOKEN, expire: 7200 }),
  primary: () => ok({ calendars: [{ calendar: { calendar_id: CALENDAR, type: "primary", role: "owner" }, user_id: "ou_bot" }] }),
  user: () => ok({ user_list: [{ user_id: "ou_recruiter", email: "recruiter@agency.example" }] }),
  create: () => ok({ event: { event_id: EVENT, organizer_calendar_id: CALENDAR } }),
  attendees: () => ok({ attendees: [] }),
  empty: () => ok(),
};

/** Replies per "METHOD /path" (no query); an unrouted call fails the test. */
function stubFetch(overrides: Record<string, (call: Call) => Response> = {}) {
  const table: Record<string, (call: Call) => Response> = {
    "POST /open-apis/auth/v3/tenant_access_token/internal": routes.token,
    "POST /open-apis/calendar/v4/calendars/primary": routes.primary,
    "POST /open-apis/contact/v3/users/batch_get_id": routes.user,
    [`POST /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events`]: routes.create,
    [`POST /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}/attendees`]: routes.attendees,
    [`PATCH /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}`]: routes.empty,
    [`DELETE /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}`]: routes.empty,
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

const find = (method: string, pathEnd: string) => calls.filter((c) => c.method === method && new URL(c.url).pathname.endsWith(pathEnd));
const idempotencyKeyOf = (call: Call) => new URL(call.url).searchParams.get("idempotency_key") ?? "";

beforeEach(async () => {
  calls = [];
  vi.resetModules(); // token and calendar caches live in the module
  vi.stubEnv("LARK_APP_ID", APP_ID);
  vi.stubEnv("LARK_APP_SECRET", APP_SECRET);
  vi.stubEnv("LARK_API_BASE", "");
  vi.stubEnv("LARK_CALENDAR_ID", "");
  ({ larkCalendar: lark } = await import("@/lib/meetings/lark"));
  ({ CalendarError } = await import("@/lib/meetings/types"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Runs the promise and returns the CalendarError it rejects with. */
async function failure(p: Promise<unknown>): Promise<CalendarErrorClass> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(CalendarError);
  return e as CalendarErrorClass;
}

function expectNoLeak(e: Error) {
  for (const secret of [APP_SECRET, TOKEN, JOIN_URL, "secret-token-123", "Bearer"]) expect(e.message).not.toContain(secret);
}

describe("missing()", () => {
  it("lists exactly the unset required variables, never values", () => {
    vi.stubEnv("LARK_APP_ID", "");
    vi.stubEnv("LARK_APP_SECRET", "");
    expect(lark.missing()).toEqual(["LARK_APP_ID", "LARK_APP_SECRET"]);
    vi.stubEnv("LARK_APP_ID", APP_ID);
    expect(lark.missing()).toEqual(["LARK_APP_SECRET"]);
    vi.stubEnv("LARK_APP_ID", "");
    vi.stubEnv("LARK_APP_SECRET", APP_SECRET);
    expect(lark.missing()).toEqual(["LARK_APP_ID"]);
    vi.stubEnv("LARK_APP_ID", APP_ID);
    expect(lark.missing()).toEqual([]);
  });

  it("treats a blank value as unset and ignores the optional variables", () => {
    vi.stubEnv("LARK_APP_SECRET", "   ");
    expect(lark.missing()).toEqual(["LARK_APP_SECRET"]);
    vi.stubEnv("LARK_APP_SECRET", APP_SECRET);
    expect(lark.missing()).toEqual([]);
  });

  it("identifies itself", () => {
    expect(lark.provider).toBe("lark");
    expect(lark.label).toBe("Lark Calendar");
  });
});

describe("schedule()", () => {
  it("signs in, finds the app calendar and the recruiter, creates the event, then adds both attendees", async () => {
    stubFetch();
    const result = await lark.schedule(input);

    expect(result).toEqual({ provider: "lark", eventId: EVENT, calendarId: CALENDAR });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /open-apis/auth/v3/tenant_access_token/internal",
      "POST /open-apis/calendar/v4/calendars/primary",
      "POST /open-apis/contact/v3/users/batch_get_id",
      `POST /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events`,
      `POST /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}/attendees`,
    ]);

    const [token, primary, lookup, create, attendees] = calls as [Call, Call, Call, Call, Call];

    expect(token.url).toBe(`${BASE}/open-apis/auth/v3/tenant_access_token/internal`);
    expect(token.body).toEqual({ app_id: APP_ID, app_secret: APP_SECRET });
    expect(token.headers.Authorization).toBeUndefined();
    expect(token.headers["Content-Type"]).toBe("application/json; charset=utf-8");

    expect(primary.url).toBe(`${BASE}/open-apis/calendar/v4/calendars/primary`);
    expect(primary.headers.Authorization).toBe(`Bearer ${TOKEN}`);

    expect(lookup.url).toBe(`${BASE}/open-apis/contact/v3/users/batch_get_id?user_id_type=open_id`);
    expect(lookup.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(lookup.body).toEqual({ emails: ["recruiter@agency.example"] });

    expect(create.url).toMatch(new RegExp(`^${BASE}/open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events\\?idempotency_key=[0-9a-f]{64}$`));
    expect(create.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(create.headers["Content-Type"]).toBe("application/json; charset=utf-8");
    expect(create.body).toEqual({
      summary: "Interview: Senior Accountant",
      description: `Your private interview link: ${JOIN_URL}`,
      need_notification: true,
      start_time: { timestamp: "1797732000", timezone: "Asia/Singapore" },
      end_time: { timestamp: "1797733800", timezone: "Asia/Singapore" },
      vchat: { vc_type: "third_party", icon_type: "default", description: "Join the AI interview", meeting_url: `${JOIN_URL}?lk_jump_to_browser=true` },
      visibility: "private",
      attendee_ability: "none",
    });

    expect(attendees.url).toBe(`${BASE}/open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}/attendees?user_id_type=open_id`);
    expect(attendees.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(attendees.body).toEqual({
      attendees: [
        { type: "user", user_id: "ou_recruiter" },
        { type: "third_party", third_party_email: "dewi@example.com" },
      ],
      need_notification: true,
    });
  });

  it("appends lk_jump_to_browser with & when the link already has a query", async () => {
    stubFetch();
    await lark.schedule({ ...input, joinUrl: JOIN_URL_WITH_QUERY });
    const create = find("POST", "/events")[0] as Call;
    expect((create.body as { vchat: { meeting_url: string } }).vchat.meeting_url).toBe(`${JOIN_URL_WITH_QUERY}&lk_jump_to_browser=true`);
  });

  it("uses LARK_CALENDAR_ID without asking for the primary calendar", async () => {
    vi.stubEnv("LARK_CALENDAR_ID", CALENDAR);
    stubFetch();
    const result = await lark.schedule(input);
    expect(result.calendarId).toBe(CALENDAR);
    expect(find("POST", "/calendars/primary")).toHaveLength(0);
  });

  it("talks to LARK_API_BASE (Feishu tenants), ignoring a trailing slash", async () => {
    vi.stubEnv("LARK_API_BASE", "https://open.feishu.cn/");
    stubFetch();
    await lark.schedule(input);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.url.startsWith("https://open.feishu.cn/open-apis/")).toBe(true);
  });

  it("reuses the token and the primary calendar on the next call", async () => {
    stubFetch();
    await lark.schedule(input);
    await lark.schedule({ ...input, idempotencyKey: "invite-43" });
    expect(find("POST", "/tenant_access_token/internal")).toHaveLength(1);
    expect(find("POST", "/calendars/primary")).toHaveLength(1);
    expect(find("POST", "/events")).toHaveLength(2);
  });

  it("makes retries safe: the same invite sends the same idempotency key, another invite a different one", async () => {
    stubFetch();
    await lark.schedule(input);
    await lark.schedule(input);
    await lark.schedule({ ...input, idempotencyKey: "invite-43" });
    const keys = find("POST", "/events").map(idempotencyKeyOf);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("keeps the idempotency key within Lark's 32-128 characters for any caller key", async () => {
    stubFetch();
    await lark.schedule({ ...input, idempotencyKey: "x" });
    await lark.schedule({ ...input, idempotencyKey: "y".repeat(500) });
    for (const c of find("POST", "/events")) {
      const key = idempotencyKeyOf(c);
      expect(key.length).toBeGreaterThanOrEqual(32);
      expect(key.length).toBeLessThanOrEqual(128);
    }
  });

  it("stops with a clear message, before creating anything, when the recruiter is not a Lark user", async () => {
    stubFetch({ "POST /open-apis/contact/v3/users/batch_get_id": () => ok({ user_list: [{ email: "recruiter@agency.example" }] }) });
    const e = await failure(lark.schedule(input));
    expect(e.message).toBe("The recruiter's email is not a Lark user in this organisation.");
    expect(e.provider).toBe("lark");
    expect(find("POST", "/events")).toHaveLength(0);
  });

  it("maps an error answered with HTTP 200 and a non-zero code to a CalendarError that leaks nothing", async () => {
    stubFetch({
      [`POST /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events`]: () =>
        json(200, { code: 99999, msg: `boom for ${APP_SECRET} ${TOKEN} ${JOIN_URL}`, error: { log_id: JOIN_URL } }),
    });
    const e = await failure(lark.schedule(input));
    expect(e.status).toBe(200);
    expect(e.code).toBe("99999");
    expect(e.message).toBe("Lark could not create the calendar event.");
    expectNoLeak(e);
  });

  it("maps a documented HTTP error code to a recruiter-safe sentence", async () => {
    stubFetch({
      [`POST /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events`]: () => json(403, { code: 191002, msg: `no access ${JOIN_URL}` }),
    });
    const e = await failure(lark.schedule(input));
    expect(e.status).toBe(403);
    expect(e.code).toBe("191002");
    expect(e.message).toBe("The Lark app is not allowed to change events on that calendar.");
    expectNoLeak(e);
  });

  it("reports rejected credentials without echoing them, and does not go on", async () => {
    stubFetch({ "POST /open-apis/auth/v3/tenant_access_token/internal": () => json(400, { code: 10003, msg: `invalid ${APP_SECRET}` }) });
    const e = await failure(lark.schedule(input));
    expect(e.code).toBe("10003");
    expect(e.message).toBe("Lark could not sign in with the app credentials.");
    expectNoLeak(e);
    expect(calls).toHaveLength(1);
  });

  it("turns a network failure into a CalendarError without the cause text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error(`connect ECONNREFUSED ${JOIN_URL} ${APP_SECRET}`);
      }),
    );
    const e = await failure(lark.schedule(input));
    expect(e.message).toBe("Could not reach the calendar service.");
    expectNoLeak(e);
  });

  it("uses the caller's joinLabel as the event's join-button text", async () => {
    stubFetch();
    await lark.schedule({ ...input, joinLabel: "Join the meeting" });
    const create = find("POST", "/events")[0] as Call;
    expect((create.body as { vchat: { description: string } }).vchat.description).toBe("Join the meeting");
  });

  it("does not delete anything when the attendees are added", async () => {
    stubFetch();
    await lark.schedule(input);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("fails when the attendees cannot be added, without leaking, and removes the unfinished event quietly", async () => {
    stubFetch({
      [`POST /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}/attendees`]: () => json(400, { code: 190002, msg: `bad ${input.candidate.email}` }),
    });
    const e = await failure(lark.schedule(input));
    expect(e.code).toBe("190002");
    expect(e.message).toBe("Lark could not invite the attendees.");
    expect(e.message).not.toContain("dewi@example.com");

    const deletes = calls.filter((c) => c.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.url).toBe(`${BASE}/open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}?need_notification=false`);
    expect(deletes[0]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    // The cleanup comes after the failed attendees call, not before.
    expect(calls.indexOf(deletes[0]!)).toBe(calls.length - 1);
  });

  it("still throws the attendees error, not a cleanup error, when the cleanup fails too", async () => {
    stubFetch({
      [`POST /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}/attendees`]: () => json(400, { code: 190002, msg: "bad" }),
      [`DELETE /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}`]: () => json(500, { code: 190003, msg: `${APP_SECRET} ${JOIN_URL}` }),
    });
    const e = await failure(lark.schedule(input));
    expect(e.code).toBe("190002");
    expect(e.message).toBe("Lark could not invite the attendees.");
    expectNoLeak(e);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });

  it("does not try to remove an event when creating it failed", async () => {
    stubFetch({ [`POST /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events`]: () => json(400, { code: 190002, msg: "bad" }) });
    await failure(lark.schedule(input));
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("rejects an answer it cannot read", async () => {
    stubFetch({ [`POST /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events`]: () => ok({ event: {} }) });
    const e = await failure(lark.schedule(input));
    expect(e.message).toBe("Lark sent an answer we could not read.");
  });

  it("rejects a link that is not a URL without echoing it", async () => {
    stubFetch();
    const e = await failure(lark.schedule({ ...input, joinUrl: "not a url secret-token-123" }));
    expect(e.message).toBe("The interview link is not a valid URL.");
    expectNoLeak(e);
    expect(find("POST", "/events")).toHaveLength(0);
  });
});

describe("update()", () => {
  it("patches title, description, times and link, and notifies attendees", async () => {
    stubFetch();
    await lark.update(stored, {
      ...input,
      title: "Interview: Senior Accountant (moved)",
      joinUrl: JOIN_URL_WITH_QUERY,
      joinLabel: "Join the meeting",
      description: `New link: ${JOIN_URL_WITH_QUERY}`,
      start: new Date("2026-12-21T05:00:00Z"),
      end: new Date("2026-12-21T05:30:00Z"),
    });

    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch).toBeDefined();
    expect(patch!.url).toBe(`${BASE}/open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}`);
    expect(patch!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(patch!.headers["Content-Type"]).toBe("application/json; charset=utf-8");
    expect(patch!.body).toEqual({
      summary: "Interview: Senior Accountant (moved)",
      description: `New link: ${JOIN_URL_WITH_QUERY}`,
      need_notification: true,
      start_time: { timestamp: "1797829200", timezone: "Asia/Singapore" },
      end_time: { timestamp: "1797831000", timezone: "Asia/Singapore" },
      vchat: { vc_type: "third_party", icon_type: "default", description: "Join the meeting", meeting_url: `${JOIN_URL_WITH_QUERY}&lk_jump_to_browser=true` },
    });
  });

  it("uses the stored calendar, not the primary one, and reuses the cached token", async () => {
    stubFetch();
    await lark.update(stored, input);
    await lark.update(stored, input);
    expect(find("POST", "/calendars/primary")).toHaveLength(0);
    expect(find("POST", "/tenant_access_token/internal")).toHaveLength(1);
  });

  it("maps a provider error to a CalendarError that leaks nothing", async () => {
    stubFetch({
      [`PATCH /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}`]: () => json(200, { code: 193002, msg: `${APP_SECRET} ${JOIN_URL}` }),
    });
    const e = await failure(lark.update(stored, input));
    expect(e.code).toBe("193002");
    expect(e.message).toBe("The Lark app is not allowed to change events on that calendar.");
    expectNoLeak(e);
  });
});

describe("cancel()", () => {
  const deletePath = `DELETE /open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}`;

  it("deletes the event and notifies attendees", async () => {
    stubFetch();
    await lark.cancel(stored);
    const del = calls.find((c) => c.method === "DELETE");
    expect(del).toBeDefined();
    expect(del!.url).toBe(`${BASE}/open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}?need_notification=true`);
    expect(del!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(del!.body).toBeUndefined();
  });

  it.each([
    ["event not found (404, 193001)", () => json(404, { code: 193001, msg: "event not found" })],
    ["event is deleted (403, 193003)", () => json(403, { code: 193003, msg: "event is deleted" })],
    ["a bare 404 with no Lark body", () => new Response("not found", { status: 404 })],
  ])("succeeds when the event is already gone: %s", async (_name, reply) => {
    stubFetch({ [deletePath]: reply });
    await expect(lark.cancel(stored)).resolves.toBeUndefined();
  });

  it.each([
    ["the app's bot ability is off (404, 190007)", () => json(404, { code: 190007, msg: "app bot_id not found" }), "The Lark app needs its bot ability turned on."],
    ["the calendar is missing (404, 191000)", () => json(404, { code: 191000, msg: "calendar not found" }), "The Lark calendar was not found or cannot hold events."],
    ["the server fails (500)", () => json(500, { code: 190003, msg: `internal ${JOIN_URL}` }), "Lark could not cancel the calendar event."],
    ["a 200 with another code", () => json(200, { code: 12345, msg: APP_SECRET }), "Lark could not cancel the calendar event."],
  ])("still fails when %s", async (_name, reply, message) => {
    stubFetch({ [deletePath]: reply });
    const e = await failure(lark.cancel(stored));
    expect(e.message).toBe(message);
    expectNoLeak(e);
  });
});
