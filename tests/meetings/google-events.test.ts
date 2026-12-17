import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarError as CalendarErrorClass, ScheduledEvent } from "@/lib/meetings/types";
import { api, apiCalls, at, CalendarError, input, JOIN_URL, load, ORGANIZER, PEM, resetGoogle, SA_EMAIL, stubGoogle } from "./google-fixture";

const event: ScheduledEvent = { provider: "google", eventId: "0123456789abcdef", calendarId: ORGANIZER };

beforeEach(resetGoogle);

describe("schedule", () => {
  it("inserts the event as the organizer with the interview link and no Meet conference", async () => {
    const google = await load();
    const result = await google.schedule(input);

    const call = at(apiCalls());
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all");
    expect(call.headers.authorization).toBe("Bearer token-1");
    expect(call.headers["content-type"]).toBe("application/json");

    const body = JSON.parse(call.body!);
    expect(body).toEqual({
      id: result.eventId,
      summary: "Interview: Senior Accountant",
      description: `Your private interview link: ${JOIN_URL}`,
      location: JOIN_URL,
      start: { dateTime: "2027-01-10T02:00:00.000Z", timeZone: "Asia/Singapore" },
      end: { dateTime: "2027-01-10T02:45:00.000Z", timeZone: "Asia/Singapore" },
      attendees: [{ email: "dewi@example.com", displayName: "Dewi Lestari" }],
      guestsCanInviteOthers: false,
      guestsCanSeeOtherGuests: false,
    });
    expect(body).not.toHaveProperty("conferenceData");
    expect(call.url).not.toContain("conferenceDataVersion");
    expect(result).toEqual({ provider: "google", eventId: body.id, calendarId: ORGANIZER });
  });

  it("derives an id Google accepts (a-v, 0-9, 5-1024 chars), stable per idempotency key", async () => {
    const google = await load();
    const a = await google.schedule(input);
    const again = await google.schedule(input);
    const other = await google.schedule({ ...input, idempotencyKey: "invite-43" });
    expect(a.eventId).toMatch(/^[a-v0-9]{5,1024}$/);
    expect(again.eventId).toBe(a.eventId);
    expect(other.eventId).not.toBe(a.eventId);
  });

  it("treats 409 duplicate as success, so a retry after a lost response is safe", async () => {
    const google = await load();
    const first = await google.schedule(input);
    api.status = 409;
    api.body = { error: { code: 409, errors: [{ reason: "duplicate" }] } };
    await expect(google.schedule(input)).resolves.toEqual(first);
    expect(apiCalls().map((c) => JSON.parse(c.body!).id)).toEqual([first.eventId, first.eventId]);
  });

  it("maps a provider error to a CalendarError without leaking secrets or the link", async () => {
    api.status = 403;
    api.body = { error: { code: 403, message: `forbidden ${JOIN_URL} ${PEM}`, errors: [{ reason: "forbidden" }] } };
    const google = await load();
    const error = (await google.schedule(input).catch((e: unknown) => e)) as CalendarErrorClass;
    expect(error).toBeInstanceOf(CalendarError);
    expect(error.provider).toBe("google");
    expect(error.status).toBe(403);
    expect(error.code).toBe("forbidden");
    for (const secret of [JOIN_URL, "secret-token-123", "BEGIN PRIVATE KEY", PEM.split("\n")[1], "token-1", SA_EMAIL]) {
      expect(error.message).not.toContain(secret);
    }
  });

  it("says Google is busy on rate limits and keeps Google's reason as the code", async () => {
    api.status = 403;
    api.body = { error: { code: 403, errors: [{ reason: "rateLimitExceeded" }] } };
    const error = (await (await load()).schedule(input).catch((e: unknown) => e)) as CalendarErrorClass;
    expect(error.message).toMatch(/busy/);
    expect(error.code).toBe("rateLimitExceeded");
  });

  it("does not leak the link when the network fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError(`fetch failed for ${JOIN_URL}`))));
    const error = (await (await load()).schedule(input).catch((e: unknown) => e)) as CalendarErrorClass;
    expect(error).toBeInstanceOf(CalendarError);
    expect(error.message).not.toContain("secret-token-123");
  });
});

describe("update", () => {
  it("patches summary, description, location, start and end and notifies guests", async () => {
    const google = await load();
    const moved = { ...input, joinUrl: "https://app.example.com/i/new-token", description: "New link", start: new Date("2027-01-11T03:00:00Z"), end: new Date("2027-01-11T03:45:00Z") };
    await google.update(event, moved);

    const call = at(apiCalls());
    expect(call.method).toBe("PATCH");
    expect(call.url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events/0123456789abcdef?sendUpdates=all");
    expect(call.headers.authorization).toBe("Bearer token-1");
    expect(JSON.parse(call.body!)).toEqual({
      summary: "Interview: Senior Accountant",
      description: "New link",
      location: "https://app.example.com/i/new-token",
      start: { dateTime: "2027-01-11T03:00:00.000Z", timeZone: "Asia/Singapore" },
      end: { dateTime: "2027-01-11T03:45:00.000Z", timeZone: "Asia/Singapore" },
    });
  });

  it("fails with a CalendarError when the event no longer exists", async () => {
    api.status = 404;
    api.body = { error: { code: 404, errors: [{ reason: "notFound" }] } };
    const error = (await (await load()).update(event, input).catch((e: unknown) => e)) as CalendarErrorClass;
    expect(error).toBeInstanceOf(CalendarError);
    expect(error.status).toBe(404);
    expect(error.code).toBe("notFound");
  });
});

describe("cancel", () => {
  it("deletes the event with sendUpdates=all and no body", async () => {
    stubGoogle((call) => (call.method === "DELETE" ? new Response(null, { status: 204 }) : undefined));
    const google = await load();
    await expect(google.cancel(event)).resolves.toBeUndefined();

    const call = at(apiCalls());
    expect(call.method).toBe("DELETE");
    expect(call.url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events/0123456789abcdef?sendUpdates=all");
    expect(call.headers.authorization).toBe("Bearer token-1");
    expect(call.body).toBeUndefined();
  });

  it.each([404, 410])("succeeds when the event is already gone (%i)", async (status) => {
    api.status = status;
    api.body = { error: { code: status } };
    await expect((await load()).cancel(event)).resolves.toBeUndefined();
  });

  it("still fails on other errors", async () => {
    api.status = 500;
    api.body = { error: { code: 500 } };
    const error = (await (await load()).cancel(event).catch((e: unknown) => e)) as CalendarErrorClass;
    expect(error).toBeInstanceOf(CalendarError);
    expect(error.status).toBe(500);
  });
});
