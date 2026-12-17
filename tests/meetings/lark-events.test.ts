import { beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "./fetch-stub";
import { APP_SECRET, BASE, bodyJson, CALENDAR_ENC, calls, EVENT, EVENT_PATH, expectNoLeak, failure, find, input, JOIN_URL, JOIN_URL_WITH_QUERY, lark, loadLarkCalendar, ok, stored, stubCalendar, TOKEN } from "./lark-fixture";

beforeEach(loadLarkCalendar);

describe("inspect()", () => {
  const event = (extra: Record<string, unknown> = {}) => ok({ event: { event_id: EVENT, status: "confirmed", start_time: { timestamp: "1797732000" }, end_time: { timestamp: "1797733800" }, ...extra } });
  const people = (...items: { type: string; rsvp_status?: string }[]) => ok({ items });

  it("reports the time and both answers, reading the recruiter and the candidate by attendee type", async () => {
    stubCalendar({
      [`GET ${EVENT_PATH}`]: () => event(),
      [`GET ${EVENT_PATH}/attendees`]: () => people({ type: "user", rsvp_status: "accept" }, { type: "third_party", rsvp_status: "needs_action" }),
    });
    const status = await lark.inspect!(stored);
    expect(status).toEqual({ gone: false, start: new Date(1797732000 * 1000), end: new Date(1797733800 * 1000), recruiter: "accepted", candidate: "pending" });
  });

  it("maps decline, tentative and a removed attendee", async () => {
    stubCalendar({
      [`GET ${EVENT_PATH}`]: () => event(),
      [`GET ${EVENT_PATH}/attendees`]: () => people({ type: "user", rsvp_status: "tentative" }, { type: "third_party", rsvp_status: "decline" }),
    });
    expect(await lark.inspect!(stored)).toMatchObject({ recruiter: "tentative", candidate: "declined" });
  });

  it("says null for an attendee the calendar does not list", async () => {
    stubCalendar({ [`GET ${EVENT_PATH}`]: () => event(), [`GET ${EVENT_PATH}/attendees`]: () => people({ type: "user", rsvp_status: "accept" }) });
    expect(await lark.inspect!(stored)).toMatchObject({ recruiter: "accepted", candidate: null });
  });

  it("says gone for a cancelled event, without asking who is attending", async () => {
    stubCalendar({ [`GET ${EVENT_PATH}`]: () => event({ status: "cancelled" }) });
    expect(await lark.inspect!(stored)).toEqual({ gone: true, recruiter: null, candidate: null });
    expect(find("GET", "/attendees")).toHaveLength(0);
  });

  it("says gone when the event was deleted in Lark, and fails on any other error", async () => {
    stubCalendar({ [`GET ${EVENT_PATH}`]: () => json(200, { code: 193003, msg: "event not found" }) });
    expect((await lark.inspect!(stored)).gone).toBe(true);
    stubCalendar({ [`GET ${EVENT_PATH}`]: () => json(500, { code: 1, msg: "boom" }) });
    expectNoLeak(await failure(lark.inspect!(stored)));
  });
});

describe("update()", () => {
  it("patches title, description, times and link, and notifies attendees", async () => {
    stubCalendar();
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
    expect(patch!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(patch!.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(bodyJson(patch!)).toEqual({
      summary: "Interview: Senior Accountant (moved)",
      description: `New link: ${JOIN_URL_WITH_QUERY}`,
      need_notification: true,
      start_time: { timestamp: "1797829200", timezone: "Asia/Singapore" },
      end_time: { timestamp: "1797831000", timezone: "Asia/Singapore" },
      vchat: { vc_type: "third_party", icon_type: "default", description: "Join the meeting", meeting_url: `${JOIN_URL_WITH_QUERY}&lk_jump_to_browser=true` },
    });
  });

  it("uses the stored calendar, not the primary one, and reuses the cached token", async () => {
    stubCalendar();
    await lark.update(stored, input);
    await lark.update(stored, input);
    expect(find("POST", "/calendars/primary")).toHaveLength(0);
    expect(find("POST", "/tenant_access_token/internal")).toHaveLength(1);
  });

  it("maps a provider error to a CalendarError that leaks nothing", async () => {
    stubCalendar({ [`PATCH ${EVENT_PATH}`]: () => json(200, { code: 193002, msg: `${APP_SECRET} ${JOIN_URL}` }) });
    const e = await failure(lark.update(stored, input));
    expect(e.code).toBe("193002");
    expect(e.message).toBe("The Lark app is not allowed to change events on that calendar.");
    expectNoLeak(e);
  });
});

describe("cancel()", () => {
  const deleteRoute = `DELETE ${EVENT_PATH}`;

  it("deletes the event and notifies attendees", async () => {
    stubCalendar();
    await lark.cancel(stored);
    const del = calls.find((c) => c.method === "DELETE");
    expect(del).toBeDefined();
    expect(del!.url).toBe(`${BASE}/open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events/${EVENT}?need_notification=true`);
    expect(del!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(del!.body).toBeUndefined();
  });

  it.each([
    ["event not found (404, 193001)", () => json(404, { code: 193001, msg: "event not found" })],
    ["event is deleted (403, 193003)", () => json(403, { code: 193003, msg: "event is deleted" })],
    ["a bare 404 with no Lark body", () => new Response("not found", { status: 404 })],
  ])("succeeds when the event is already gone: %s", async (_name, reply) => {
    stubCalendar({ [deleteRoute]: reply });
    await expect(lark.cancel(stored)).resolves.toBeUndefined();
  });

  it.each([
    ["the app's bot ability is off (404, 190007)", () => json(404, { code: 190007, msg: "app bot_id not found" }), "The Lark app needs its bot ability turned on."],
    ["the calendar is missing (404, 191000)", () => json(404, { code: 191000, msg: "calendar not found" }), "The Lark calendar was not found or cannot hold events."],
    ["the server fails (500)", () => json(500, { code: 190003, msg: `internal ${JOIN_URL}` }), "Lark could not cancel the calendar event."],
    ["a 200 with another code", () => json(200, { code: 12345, msg: APP_SECRET }), "Lark could not cancel the calendar event."],
  ])("still fails when %s", async (_name, reply, message) => {
    stubCalendar({ [deleteRoute]: reply });
    const e = await failure(lark.cancel(stored));
    expect(e.message).toBe(message);
    expectNoLeak(e);
  });
});
