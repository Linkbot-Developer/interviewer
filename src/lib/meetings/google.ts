// Google Calendar adapter. A Workspace service account with domain-wide delegation acts as the organizer's mailbox.

import { createHash, createSign } from "node:crypto";
import { z } from "zod";
import { callProvider, readJson, safeCode, tokenCache } from "./http";
import { CalendarError, type CalendarAdapter, type ScheduleInput, type ScheduledEvent } from "./types";

const PROVIDER = "google";
const ENV_EMAIL = "GOOGLE_SERVICE_ACCOUNT_EMAIL";
const ENV_KEY = "GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/calendar.events";
const EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

const has = (name: string) => Boolean(process.env[name]?.trim());

const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

const caches = new Map<string, ReturnType<typeof tokenCache>>();
/** The token cache for one impersonated mailbox and scope. */
const cacheFor = (subject: string, scope: string) => {
  const key = `${scope} ${subject}`;
  let cache = caches.get(key);
  if (!cache) caches.set(key, (cache = tokenCache()));
  return cache;
};

/** The service account email and PEM key, with literal "\n" sequences in the key turned into newlines. */
function credentials(): { email: string; privateKey: string } {
  if (!has(ENV_EMAIL) || !has(ENV_KEY)) throw new CalendarError("Google Calendar is not configured.", PROVIDER);
  return {
    email: process.env[ENV_EMAIL]!.trim(),
    privateKey: process.env[ENV_KEY]!.trim().replace(/\\n/g, "\n"),
  };
}

/** An RS256 JWT that asks for a token for `scope` on behalf of `subject`, valid for one hour. */
function signedAssertion(subject: string, scope: string): string {
  const { email, privateKey } = credentials();
  const iat = Math.floor(Date.now() / 1000);
  const unsigned = [
    b64url(JSON.stringify({ alg: "RS256", typ: "JWT" })),
    b64url(JSON.stringify({ iss: email, sub: subject, scope, aud: TOKEN_URL, iat, exp: iat + 3600 })),
  ].join(".");
  try {
    return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(privateKey, "base64url")}`;
  } catch {
    throw new CalendarError("The Google service-account key is not valid.", PROVIDER);
  }
}

const tokenResponse = z.object({ access_token: z.string().min(1), expires_in: z.number().positive().optional() });
const errorBody = z.object({
  error: z.union([
    z.string(),
    z.object({ status: z.string().optional(), errors: z.array(z.object({ reason: z.string().optional() })).optional() }),
  ]),
});

/** Google's short error code, such as `invalid_grant` or `rateLimitExceeded`. Nothing else from the body is kept. */
async function providerCode(res: Response): Promise<string | undefined> {
  try {
    const parsed = errorBody.safeParse(await res.json());
    if (!parsed.success) return undefined;
    const { error } = parsed.data;
    return safeCode(typeof error === "string" ? error : (error.errors?.[0]?.reason ?? error.status));
  } catch {
    return undefined;
  }
}

async function failure(res: Response, what: string): Promise<CalendarError> {
  const code = await providerCode(res);
  const busy = res.status === 429 || (res.status === 403 && /ratelimit/i.test(code ?? ""));
  let message: string;
  if (busy) message = "Google Calendar is busy. Try again in a minute.";
  else if (res.status === 401 || res.status === 403)
    message = `Google did not allow Interviewer to ${what} for this mailbox. Ask your Workspace admin to check domain-wide delegation for the calendar.events scope.`;
  else if (res.status === 404) message = "That calendar event no longer exists in Google Calendar.";
  else if (res.status >= 500) message = "Google Calendar is unavailable. Try again shortly.";
  else message = `Google Calendar could not ${what}.`;
  return new CalendarError(message, PROVIDER, res.status, code);
}

async function accessToken(subject: string, scope: string): Promise<string> {
  if (!subject.trim()) throw new CalendarError("No organizer mailbox is set for this calendar event.", PROVIDER);
  return cacheFor(subject, scope).get(async () => {
    const assertion = signedAssertion(subject, scope);
    const res = await callProvider(PROVIDER, TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    });
    if (!res.ok) throw await failure(res, "sign in");
    const parsed = tokenResponse.safeParse(await readJson(res));
    if (!parsed.success) throw new CalendarError("Google returned an unexpected sign-in answer.", PROVIDER, res.status);
    return { token: parsed.data.access_token, expiresInSec: parsed.data.expires_in ?? 3600 };
  });
}

/**
 * Calls a Google API as `subject` with a delegated token for `scope`, retrying once with a fresh token on a 401.
 * Token or network failures throw CalendarError; API answers are returned as is.
 */
export async function googleCall(subject: string, scope: string, method: string, url: string, body?: unknown): Promise<Response> {
  const send = async () =>
    callProvider(PROVIDER, url, {
      method,
      headers: {
        authorization: `Bearer ${await accessToken(subject, scope)}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const res = await send();
  if (res.status !== 401) return res;
  cacheFor(subject, scope).clear();
  return send();
}

/** A stable Google event id for an invite: lowercase hex fits Google's base32hex id alphabet. */
const eventIdFor = (idempotencyKey: string) => createHash("sha256").update(idempotencyKey).digest("hex");

const eventPath = (eventId: string) => `${EVENTS_URL}/${encodeURIComponent(eventId)}?sendUpdates=all`;

/** Event fields shared by insert and patch. The join link goes in the location field. */
function whenFields(input: ScheduleInput) {
  return {
    summary: input.title,
    description: input.description,
    location: input.joinUrl,
    start: { dateTime: input.start.toISOString(), timeZone: input.timeZone },
    end: { dateTime: input.end.toISOString(), timeZone: input.timeZone },
  };
}

export const googleCalendar: CalendarAdapter = {
  provider: "google",
  label: "Google Calendar",

  missing() {
    return [ENV_EMAIL, ENV_KEY].filter((name) => !has(name));
  },

  async schedule(input) {
    const id = eventIdFor(input.idempotencyKey);
    const res = await googleCall(input.organizerEmail, SCOPE, "POST", `${EVENTS_URL}?sendUpdates=all`, {
      id,
      ...whenFields(input),
      attendees: [{ email: input.candidate.email, displayName: input.candidate.name }],
      guestsCanInviteOthers: false,
      guestsCanSeeOtherGuests: false,
    });
    if (!res.ok && res.status !== 409) throw await failure(res, "create the invite");
    return { provider: "google", eventId: id, calendarId: input.organizerEmail };
  },

  async update(event: ScheduledEvent, input) {
    const res = await googleCall(event.calendarId, SCOPE, "PATCH", eventPath(event.eventId), whenFields(input));
    if (!res.ok) throw await failure(res, "update the invite");
  },

  async cancel(event: ScheduledEvent) {
    const res = await googleCall(event.calendarId, SCOPE, "DELETE", eventPath(event.eventId));
    if (!res.ok && res.status !== 404 && res.status !== 410) throw await failure(res, "cancel the invite");
  },
};
