import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduledEvent } from "@/lib/meetings/types";
import { json, stubFetch } from "./fetch-stub";
import { CalendarError, calls, graphCalls, input, JOIN_URL, load, MAILBOX, stubGraph } from "./microsoft-calendar-fixture";
import { SECRET, stubMicrosoftEnv, TOKEN } from "./microsoft-fixture";

const event: ScheduledEvent = { provider: "microsoft", eventId: "AAMk=-id/1", calendarId: input.organizerEmail };

beforeEach(stubMicrosoftEnv);

describe("schedule()", () => {
  it("POSTs the event to the organizer's mailbox with the documented body", async () => {
    stubGraph(() => json(201, { id: "AAMk-event-1" }));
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
    stubGraph(() => json(201, { id: "evt-1" }));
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
    stubGraph(() => json(201, { id: "evt-1" }));
    await (await load()).schedule({ ...input, start: new Date("2027-03-01T17:30:00+08:00"), end: new Date("2027-03-01T18:15:00+08:00") });
    const body = JSON.parse(graphCalls()[0]!.body!);
    expect(body.start).toEqual({ dateTime: "2027-03-01T09:30:00", timeZone: "UTC" });
    expect(body.end).toEqual({ dateTime: "2027-03-01T10:15:00", timeZone: "UTC" });
  });

  it("rejects an invalid or empty time range before calling Graph", async () => {
    stubGraph(() => json(201, { id: "evt-1" }));
    const a = await load();
    await expect(a.schedule({ ...input, end: input.start })).rejects.toBeInstanceOf(CalendarError);
    await expect(a.schedule({ ...input, start: new Date("nope") })).rejects.toBeInstanceOf(CalendarError);
    expect(calls).toHaveLength(0);
  });

  it("maps a Graph error to a CalendarError that leaks neither the secret, the token nor the link", async () => {
    stubGraph(() =>
      json(404, { error: { code: "ErrorInvalidUser", message: `Bad ${SECRET} ${TOKEN} ${JOIN_URL} sam@example.com` } }),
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
    stubGraph(() => json(403, { error: { code: `Access denied for ${JOIN_URL}`, message: "x" } }));
    const err = await (await load()).schedule(input).catch((e) => e);
    expect(err.status).toBe(403);
    expect(err.message).toMatch(/permission|access/i);
    expect(err.code).toBeUndefined();
  });

  it("fails when Graph answers 201 without an event id", async () => {
    stubGraph(() => json(201, {}));
    await expect((await load()).schedule(input)).rejects.toBeInstanceOf(CalendarError);
  });

  it("survives a non-JSON error body", async () => {
    stubGraph(() => new Response("<html>bad gateway</html>", { status: 502 }));
    const err = await (await load()).schedule(input).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.status).toBe(502);
    expect(err.message).not.toContain("html");
  });
});

describe("update()", () => {
  it("PATCHes subject, body, start and end on the stored event", async () => {
    stubGraph(() => json(200, { id: event.eventId }));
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
    stubGraph(() => json(404, { error: { code: "ErrorItemNotFound", message: JOIN_URL } }));
    const err = await (await load()).update(event, input).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.status).toBe(404);
    expect(err.message).not.toContain(JOIN_URL);
  });
});

describe("cancel()", () => {
  it("POSTs to the cancel action with a short comment", async () => {
    stubGraph(() => new Response(null, { status: 202 }));
    await (await load()).cancel(event);

    const c = graphCalls()[0]!;
    expect(c.method).toBe("POST");
    expect(c.url).toBe(`https://graph.microsoft.com/v1.0/users/${MAILBOX}/events/${encodeURIComponent(event.eventId)}/cancel`);
    expect(c.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(c.body!)).toEqual({ comment: "Interview cancelled." });
  });

  it("succeeds when the event is already gone (404)", async () => {
    stubGraph(() => json(404, { error: { code: "ErrorItemNotFound" } }));
    await expect((await load()).cancel(event)).resolves.toBeUndefined();
  });

  it("surfaces other failures as CalendarError", async () => {
    stubGraph(() => json(403, { error: { code: "ErrorAccessDenied", message: SECRET } }));
    const err = await (await load()).cancel(event).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.status).toBe(403);
    expect(err.message).not.toContain(SECRET);
  });
});

describe("network failures", () => {
  it("become a CalendarError (via callProvider) without leaking the URL", async () => {
    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    const err = await (await load()).schedule(input).catch((e) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect(err.message).not.toContain("tenant-1");
  });
});
