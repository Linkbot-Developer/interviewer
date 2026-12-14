import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarError as CalendarErrorClass, ScheduleInput, ScheduledEvent } from "@/lib/meetings/types";

const SA_EMAIL = "interviewer@project.iam.gserviceaccount.com";
const JOIN_URL = "https://app.example.com/i/secret-token-123";
const ORGANIZER = "recruiter@agency.example";

const { privateKey: PEM, publicKey } = (() => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey: pair.publicKey,
  };
})();

const input: ScheduleInput = {
  title: "Interview: Senior Accountant",
  description: `Your private interview link: ${JOIN_URL}`,
  joinUrl: JOIN_URL,
  start: new Date("2027-01-10T02:00:00Z"),
  end: new Date("2027-01-10T02:45:00Z"),
  timeZone: "Asia/Singapore",
  candidate: { name: "Dewi Lestari", email: "dewi@example.com" },
  organizerEmail: ORGANIZER,
  idempotencyKey: "invite-42",
};

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
let calls: Call[];
let apiStatus: number;
let apiBody: unknown;
let tokenCounter = 0;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function stubFetch(handler?: (call: Call) => Response | undefined) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call: Call = {
        url,
        method: init.method ?? "GET",
        headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>)),
        body: init.body ? init.body.toString() : "",
      };
      calls.push(call);
      const custom = handler?.(call);
      if (custom) return custom;
      if (url === "https://oauth2.googleapis.com/token") return json(200, { access_token: `token-${++tokenCounter}`, expires_in: 3599, token_type: "Bearer" });
      return json(apiStatus, apiBody);
    }),
  );
}

const at = <T,>(list: T[], index = 0): T => {
  const item = list[index];
  if (item === undefined) throw new Error(`expected an entry at index ${index}`);
  return item;
};
const apiCalls = () => calls.filter((c) => !c.url.startsWith("https://oauth2.googleapis.com"));
const tokenCalls = () => calls.filter((c) => c.url.startsWith("https://oauth2.googleapis.com"));

// Fresh modules per test so the per-mailbox token cache starts empty. types.ts is reloaded too,
// so the CalendarError class the adapter throws is the one captured here.
let CalendarError: typeof CalendarErrorClass;
async function load() {
  vi.resetModules();
  ({ CalendarError } = await import("@/lib/meetings/types"));
  return (await import("@/lib/meetings/google")).googleCalendar;
}

beforeEach(() => {
  calls = [];
  apiStatus = 200;
  apiBody = { id: "ignored" };
  tokenCounter = 0;
  vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL", SA_EMAIL);
  vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", PEM);
  stubFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("googleCalendar.missing", () => {
  it("is empty when both variables are set", async () => {
    expect((await load()).missing()).toEqual([]);
  });

  it("lists exactly the unset variables, by name", async () => {
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", "");
    expect((await load()).missing()).toEqual(["GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY"]);
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL", "  ");
    expect((await load()).missing()).toEqual(["GOOGLE_SERVICE_ACCOUNT_EMAIL", "GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY"]);
  });
});

describe("authentication", () => {
  it("exchanges an RS256 JWT for the organizer with the jwt-bearer grant", async () => {
    const google = await load();
    const before = Math.floor(Date.now() / 1000);
    await google.schedule(input);

    const token = at(tokenCalls());
    expect(token.method).toBe("POST");
    expect(token.url).toBe("https://oauth2.googleapis.com/token");
    expect(token.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(token.body);
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");

    const [header, claims, signature] = form.get("assertion")!.split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const payload = JSON.parse(Buffer.from(claims, "base64url").toString());
    expect(payload).toMatchObject({
      iss: SA_EMAIL,
      sub: ORGANIZER,
      scope: "https://www.googleapis.com/auth/calendar.events",
      aud: "https://oauth2.googleapis.com/token",
    });
    expect(payload.iat).toBeGreaterThanOrEqual(before);
    expect(payload.exp - payload.iat).toBeLessThanOrEqual(3600);
    const verifier = createVerify("RSA-SHA256").update(`${header}.${claims}`);
    expect(verifier.verify(publicKey, signature, "base64url")).toBe(true);
  });

  it("accepts a private key whose newlines are literal backslash-n sequences", async () => {
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", PEM.trim().replace(/\n/g, "\\n"));
    const google = await load();
    await expect(google.schedule(input)).resolves.toMatchObject({ provider: "google" });
  });

  it("reuses the token for the same mailbox but not across mailboxes", async () => {
    const google = await load();
    await google.schedule(input);
    await google.schedule({ ...input, idempotencyKey: "invite-43" });
    expect(tokenCalls()).toHaveLength(1);
    expect(apiCalls().map((c) => c.headers.authorization)).toEqual(["Bearer token-1", "Bearer token-1"]);

    await google.schedule({ ...input, organizerEmail: "other@agency.example", idempotencyKey: "invite-44" });
    expect(tokenCalls()).toHaveLength(2);
    expect(at(apiCalls(), 2).headers.authorization).toBe("Bearer token-2");
  });

  it("impersonates the stored calendarId when updating or cancelling", async () => {
    const google = await load();
    await google.cancel({ provider: "google", eventId: "abc12", calendarId: ORGANIZER });
    const claims = JSON.parse(Buffer.from(new URLSearchParams(at(tokenCalls()).body).get("assertion")!.split(".")[1]!, "base64url").toString());
    expect(claims.sub).toBe(ORGANIZER);
  });

  it("fetches a fresh token and retries once when the API answers 401", async () => {
    let first = true;
    stubFetch((call) => {
      if (call.url.includes("/calendar/v3/") && first) {
        first = false;
        return json(401, { error: { code: 401, status: "UNAUTHENTICATED" } });
      }
    });
    const google = await load();
    await expect(google.schedule(input)).resolves.toMatchObject({ provider: "google" });
    expect(tokenCalls()).toHaveLength(2);
    expect(apiCalls().map((c) => c.headers.authorization)).toEqual(["Bearer token-1", "Bearer token-2"]);
  });

  it("reports a missing configuration without calling Google", async () => {
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", "");
    const google = await load();
    await expect(google.schedule(input)).rejects.toMatchObject({ name: "CalendarError", provider: "google" });
    expect(calls).toHaveLength(0);
  });

  it("maps an unusable private key to a CalendarError that does not echo it", async () => {
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", "-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----");
    const google = await load();
    const error = await google.schedule(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CalendarError);
    expect((error as Error).message).not.toContain("not-a-real-key");
    expect(calls).toHaveLength(0);
  });

  it("maps a delegation refusal to a recruiter-safe CalendarError with Google's code", async () => {
    stubFetch((call) =>
      call.url === "https://oauth2.googleapis.com/token"
        ? json(401, { error: "unauthorized_client", error_description: `Client is unauthorized ${PEM}` })
        : undefined,
    );
    const google = await load();
    const error = (await google.schedule(input).catch((e: unknown) => e)) as CalendarErrorClass;
    expect(error).toBeInstanceOf(CalendarError);
    expect(error.status).toBe(401);
    expect(error.code).toBe("unauthorized_client");
    expect(error.message).toMatch(/domain-wide delegation/);
    expect(error.message).not.toContain("BEGIN PRIVATE KEY");
    expect(apiCalls()).toHaveLength(0);
  });
});

describe("schedule", () => {
  it("inserts the event as the organizer with the interview link and no Meet conference", async () => {
    const google = await load();
    const result = await google.schedule(input);

    const call = at(apiCalls());
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all");
    expect(call.headers.authorization).toBe("Bearer token-1");
    expect(call.headers["content-type"]).toBe("application/json");

    const body = JSON.parse(call.body);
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
    apiStatus = 409;
    apiBody = { error: { code: 409, errors: [{ reason: "duplicate" }] } };
    await expect(google.schedule(input)).resolves.toEqual(first);
    expect(apiCalls().map((c) => JSON.parse(c.body).id)).toEqual([first.eventId, first.eventId]);
  });

  it("maps a provider error to a CalendarError without leaking secrets or the link", async () => {
    apiStatus = 403;
    apiBody = { error: { code: 403, message: `forbidden ${JOIN_URL} ${PEM}`, errors: [{ reason: "forbidden" }] } };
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
    apiStatus = 403;
    apiBody = { error: { code: 403, errors: [{ reason: "rateLimitExceeded" }] } };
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
  const event: ScheduledEvent = { provider: "google", eventId: "0123456789abcdef", calendarId: ORGANIZER };

  it("patches summary, description, location, start and end and notifies guests", async () => {
    const google = await load();
    const moved = { ...input, joinUrl: "https://app.example.com/i/new-token", description: "New link", start: new Date("2027-01-11T03:00:00Z"), end: new Date("2027-01-11T03:45:00Z") };
    await google.update(event, moved);

    const call = at(apiCalls());
    expect(call.method).toBe("PATCH");
    expect(call.url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events/0123456789abcdef?sendUpdates=all");
    expect(call.headers.authorization).toBe("Bearer token-1");
    expect(JSON.parse(call.body)).toEqual({
      summary: "Interview: Senior Accountant",
      description: "New link",
      location: "https://app.example.com/i/new-token",
      start: { dateTime: "2027-01-11T03:00:00.000Z", timeZone: "Asia/Singapore" },
      end: { dateTime: "2027-01-11T03:45:00.000Z", timeZone: "Asia/Singapore" },
    });
  });

  it("fails with a CalendarError when the event no longer exists", async () => {
    apiStatus = 404;
    apiBody = { error: { code: 404, errors: [{ reason: "notFound" }] } };
    const error = (await (await load()).update(event, input).catch((e: unknown) => e)) as CalendarErrorClass;
    expect(error).toBeInstanceOf(CalendarError);
    expect(error.status).toBe(404);
    expect(error.code).toBe("notFound");
  });
});

describe("cancel", () => {
  const event: ScheduledEvent = { provider: "google", eventId: "0123456789abcdef", calendarId: ORGANIZER };

  it("deletes the event with sendUpdates=all and no body", async () => {
    apiStatus = 204;
    apiBody = null;
    stubFetch((call) => (call.method === "DELETE" ? new Response(null, { status: 204 }) : undefined));
    const google = await load();
    await expect(google.cancel(event)).resolves.toBeUndefined();

    const call = at(apiCalls());
    expect(call.method).toBe("DELETE");
    expect(call.url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events/0123456789abcdef?sendUpdates=all");
    expect(call.headers.authorization).toBe("Bearer token-1");
    expect(call.body).toBe("");
  });

  it.each([404, 410])("succeeds when the event is already gone (%i)", async (status) => {
    apiStatus = status;
    apiBody = { error: { code: status } };
    await expect((await load()).cancel(event)).resolves.toBeUndefined();
  });

  it("still fails on other errors", async () => {
    apiStatus = 500;
    apiBody = { error: { code: 500 } };
    const error = (await (await load()).cancel(event).catch((e: unknown) => e)) as CalendarErrorClass;
    expect(error).toBeInstanceOf(CalendarError);
    expect(error.status).toBe(500);
  });
});
