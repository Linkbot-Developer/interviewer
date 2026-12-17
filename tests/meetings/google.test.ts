import { createVerify } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarError as CalendarErrorClass } from "@/lib/meetings/types";
import { json } from "./fetch-stub";
import { apiCalls, at, CalendarError, calls, input, load, ORGANIZER, PEM, publicKey, resetGoogle, SA_EMAIL, stubGoogle, tokenCalls } from "./google-fixture";

beforeEach(resetGoogle);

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
    stubGoogle((call) => {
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
    stubGoogle((call) =>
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
