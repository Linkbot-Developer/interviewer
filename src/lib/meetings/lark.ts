// Lark (international) / Feishu Calendar adapter. A custom app with a tenant_access_token creates the
// event on its own primary calendar (or LARK_CALENDAR_ID). The event's meeting link is the candidate's
// private /i/<token> URL (vchat.vc_type "third_party"); nothing here joins, records or reads a meeting.
//
// Lark answers HTTP 200 with a non-zero `code` on many failures, so every response is checked for both.
// Failure messages are fixed strings: never tokens, secrets, links or response bodies.

import { createHash } from "node:crypto";
import { z } from "zod";
import { callProvider, tokenCache } from "./http";
import { CalendarError, ORGANIZER_UNKNOWN, type BusyWindow, type CalendarAdapter, type EventStatus, type Rsvp, type ScheduledEvent, type ScheduleInput } from "./types";

const REQUIRED_ENV = ["LARK_APP_ID", "LARK_APP_SECRET"] as const;
const DEFAULT_BASE = "https://open.larksuite.com";

// Documented error codes (calendar-v4 pages): 193001 event not found, 193003 event is deleted.
const EVENT_GONE_CODES = new Set(["193001", "193003"]);

const env = (name: string) => process.env[name]?.trim() ?? "";
export const apiBase = () => (env("LARK_API_BASE") || DEFAULT_BASE).replace(/\/+$/, "");
const enc = encodeURIComponent;

const fail = (message: string, status?: number, code?: number) => new CalendarError(message, "lark", status, code === undefined ? undefined : String(code));

const Envelope = z.looseObject({ code: z.number() });
const TokenBody = z.object({ tenant_access_token: z.string().min(1), expire: z.number().positive() });
const PrimaryData = z.object({ calendars: z.tuple([z.object({ calendar: z.object({ calendar_id: z.string().min(1) }) })], z.unknown()) });
const CreatedData = z.object({ event: z.object({ event_id: z.string().min(1) }) });
const UserIdData = z.object({ user_list: z.array(z.object({ user_id: z.string().optional() })) });
const FreeBusyData = z.object({ freebusy_list: z.array(z.object({ start_time: z.string(), end_time: z.string() })).default([]) });
const EventData = z.object({
  event: z.looseObject({
    status: z.string().optional(),
    start_time: z.looseObject({ timestamp: z.string() }).optional(),
    end_time: z.looseObject({ timestamp: z.string() }).optional(),
  }),
});
const AttendeesData = z.object({ items: z.array(z.looseObject({ type: z.string(), rsvp_status: z.string().optional() })).default([]) });
const OAuthToken = z.object({ access_token: z.string().min(1) });
const UserInfo = z.object({ open_id: z.string().min(1), name: z.string().optional(), en_name: z.string().optional() });

/** Recruiter-safe wording for the documented failure codes; anything else gets the generic sentence. */
function explain(what: string, status: number, code: number | undefined): string {
  switch (code) {
    case 190004:
    case 190005:
    case 190010:
      return "Lark is limiting requests right now. Try again in a minute.";
    case 190006:
      return "Lark rejected the app credentials. Check LARK_APP_ID, LARK_APP_SECRET and LARK_API_BASE.";
    case 190007:
      return "The Lark app needs its bot ability turned on.";
    case 191002:
    case 193002:
      return "The Lark app is not allowed to change events on that calendar.";
    case 191000:
    case 191001:
    case 191003:
    case 191004:
      return "The Lark calendar was not found or cannot hold events.";
    case 195100:
      return "A Lark user was not found in this organisation.";
  }
  return status === 429 ? "Lark is limiting requests right now. Try again in a minute." : `Lark could not ${what}.`;
}

interface RequestOptions {
  token?: string;
  query?: Record<string, string>;
  body?: unknown;
  /** Completes "Lark could not <what>." in the error message. */
  what: string;
}

/** One Lark call. Returns the parsed envelope when HTTP is OK and code is 0; throws CalendarError otherwise. */
async function request(method: string, path: string, { token, query, body, what }: RequestOptions) {
  const url = `${apiBase()}${path}${query ? `?${new URLSearchParams(query)}` : ""}`;
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json; charset=utf-8";
  const res = await callProvider("lark", url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw fail(res.ok ? "Lark sent an answer we could not read." : explain(what, res.status, undefined), res.status);
  }
  const envelope = Envelope.safeParse(json);
  if (!envelope.success) throw fail(res.ok ? "Lark sent an answer we could not read." : explain(what, res.status, undefined), res.status);
  const { code } = envelope.data;
  if (!res.ok || code !== 0) throw fail(explain(what, res.status, code), res.status, code);
  return envelope.data;
}

function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw fail("Lark sent an answer we could not read.");
  return parsed.data;
}

// Per app (and API host) caches, so changing credentials at run time never reuses another app's token.
const tokens = new Map<string, ReturnType<typeof tokenCache>>();
const primaryCalendars = new Map<string, string>();
const appKey = () => `${apiBase()}|${env("LARK_APP_ID")}`;

// https://open.larksuite.com/document/server-docs/getting-started/api-access-token/auth-v3/tenant_access_token_internal.md
// POST /open-apis/auth/v3/tenant_access_token/internal  {app_id, app_secret} -> {code, tenant_access_token, expire (seconds)}
export function accessToken(): Promise<string> {
  const key = appKey();
  let cache = tokens.get(key);
  if (!cache) tokens.set(key, (cache = tokenCache()));
  return cache.get(async () => {
    const answer = await request("POST", "/open-apis/auth/v3/tenant_access_token/internal", {
      body: { app_id: env("LARK_APP_ID"), app_secret: env("LARK_APP_SECRET") },
      what: "sign in with the app credentials",
    });
    const t = read(TokenBody, answer);
    return { token: t.tenant_access_token, expiresInSec: t.expire };
  });
}

// https://open.larksuite.com/document/server-docs/calendar-v4/calendar/primary.md
// POST /open-apis/calendar/v4/calendars/primary (tenant token = the app's own primary calendar; needs bot ability)
async function calendarId(token: string): Promise<string> {
  const configured = env("LARK_CALENDAR_ID");
  if (configured) return configured;
  const key = appKey();
  const cached = primaryCalendars.get(key);
  if (cached) return cached;
  const answer = await request("POST", "/open-apis/calendar/v4/calendars/primary", { token, what: "find the app's calendar" });
  const id = read(PrimaryData, answer.data).calendars[0].calendar.calendar_id;
  primaryCalendars.set(key, id);
  return id;
}

// https://open.larksuite.com/document/server-docs/contact-v3/user/batch_get_id.md
// POST /open-apis/contact/v3/users/batch_get_id?user_id_type=open_id  {emails: [...]} (scope contact:user.id:readonly).
// An email that matches nobody (or that the app may not see) comes back without a user_id.
async function organizerOpenId(token: string, email: string): Promise<string> {
  const answer = await request("POST", "/open-apis/contact/v3/users/batch_get_id", {
    token,
    query: { user_id_type: "open_id" },
    body: { emails: [email] },
    what: "look up the recruiter",
  });
  const id = read(UserIdData, answer.data).user_list.find((u) => u.user_id)?.user_id;
  if (!id) throw new CalendarError("The recruiter's email is not a Lark user in this organisation.", "lark", undefined, ORGANIZER_UNKNOWN);
  return id;
}

/** Same link with lk_jump_to_browser=true, so Lark opens it in the browser instead of its in-app view. */
function meetingUrl(joinUrl: string): string {
  let url: URL;
  try {
    url = new URL(joinUrl);
  } catch {
    throw fail("The interview link is not a valid URL.");
  }
  url.searchParams.set("lk_jump_to_browser", "true");
  return url.toString();
}

function timeInfo(date: Date, timeZone: string) {
  if (Number.isNaN(date.getTime())) throw fail("The interview time is not valid.");
  return { timestamp: String(Math.floor(date.getTime() / 1000)), timezone: timeZone };
}

/** Fields shared by create and patch. Description is sent as given (Lark parses HTML in it). */
function eventFields(input: ScheduleInput) {
  return {
    summary: input.title,
    description: input.description,
    need_notification: true,
    start_time: timeInfo(input.start, input.timeZone),
    end_time: timeInfo(input.end, input.timeZone),
    vchat: { vc_type: "third_party", icon_type: "default", description: input.joinLabel, meeting_url: meetingUrl(input.joinUrl) },
  };
}

/** Lark wants 32-128 characters; a hash keeps any caller key in range and stable across retries. */
const idempotencyKey = (key: string) => createHash("sha256").update(`interviewer:lark:${key}`).digest("hex");

const eventPath = (event: ScheduledEvent) => `/open-apis/calendar/v4/calendars/${enc(event.calendarId)}/events/${enc(event.eventId)}`;

// ---- Who is using the app: "Connect Lark" ---------------------------------------------------------------------
// The app's own login can be shared by several people, so the person is identified by signing in with Lark. The
// result is only a name and an id: it grants no access to the app and no access to anyone's calendar.

/** Lark's sign-in pages live on the "accounts" host next to the "open" API host. */
export const accountsBase = () => apiBase().replace("//open.", "//accounts.");

// https://open.larksuite.com/document/authentication-management/access-token/obtain-oauth-code
// GET <accounts host>/open-apis/authen/v1/authorize?client_id&redirect_uri&response_type=code&state
export function larkAuthorizeUrl(state: string, redirectUri: string): string {
  const query = new URLSearchParams({ client_id: env("LARK_APP_ID"), redirect_uri: redirectUri, response_type: "code", state });
  return `${accountsBase()}/open-apis/authen/v1/authorize?${query}`;
}

/**
 * Trades the one-time code for who the person is. The user access token is used once, to read their name and id,
 * and is never stored or logged.
 */
export async function larkPersonFromCode(code: string, redirectUri: string): Promise<{ openId: string; name: string }> {
  // https://open.larksuite.com/document/authentication-management/access-token/get-user-access-token
  // POST /open-apis/authen/v2/oauth/token  {grant_type, client_id, client_secret, code, redirect_uri} -> {code, access_token, ...}
  const granted = await request("POST", "/open-apis/authen/v2/oauth/token", {
    body: { grant_type: "authorization_code", client_id: env("LARK_APP_ID"), client_secret: env("LARK_APP_SECRET"), code, redirect_uri: redirectUri },
    what: "sign you in",
  });
  const { access_token } = read(OAuthToken, granted);
  // https://open.larksuite.com/document/server-docs/authentication-management/login-state-management/get
  // GET /open-apis/authen/v1/user_info (Bearer: the user's token) -> data {open_id, name, en_name, ...}
  const answer = await request("GET", "/open-apis/authen/v1/user_info", { token: access_token, what: "read who you are" });
  const user = read(UserInfo, answer.data);
  return { openId: user.open_id, name: (user.name ?? user.en_name ?? "").trim() || "Lark user" };
}

function rsvp(value: string | undefined): Rsvp {
  switch (value) {
    case "accept":
      return "accepted";
    case "decline":
    case "removed":
      return "declined";
    case "tentative":
      return "tentative";
    default:
      return "pending";
  }
}

export const larkCalendar: CalendarAdapter = {
  provider: "lark",
  label: "Lark Calendar",

  missing: () => REQUIRED_ENV.filter((name) => !env(name)),

  async schedule(input) {
    const token = await accessToken();
    const calendar = await calendarId(token);
    // Resolved before the event exists, so an unknown recruiter leaves nothing behind in the calendar.
    // A recruiter who signed in with Lark already has an id; anyone else is found by email.
    const organizer = input.organizerId ?? (await organizerOpenId(token, input.organizerEmail));

    // https://open.larksuite.com/document/server-docs/calendar-v4/calendar-event/create.md
    // POST /open-apis/calendar/v4/calendars/:calendar_id/events?idempotency_key=...  (scope calendar:calendar or calendar:calendar.event:create)
    const created = await request("POST", `/open-apis/calendar/v4/calendars/${enc(calendar)}/events`, {
      token,
      query: { idempotency_key: idempotencyKey(input.idempotencyKey) },
      body: { ...eventFields(input), visibility: "private", attendee_ability: "none" },
      what: "create the calendar event",
    });
    const eventId = read(CreatedData, created.data).event.event_id;

    // https://open.larksuite.com/document/server-docs/calendar-v4/calendar-event-attendee/create.md
    // POST /open-apis/calendar/v4/calendars/:calendar_id/events/:event_id/attendees?user_id_type=open_id
    // (scope calendar:calendar or calendar:calendar.event:update). type "third_party" takes an external email.
    try {
      await request("POST", `/open-apis/calendar/v4/calendars/${enc(calendar)}/events/${enc(eventId)}/attendees`, {
        token,
        query: { user_id_type: "open_id" },
        body: {
          attendees: [
            { type: "user", user_id: organizer },
            { type: "third_party", third_party_email: input.candidate.email },
          ],
          need_notification: true,
        },
        what: "invite the attendees",
      });
    } catch (e) {
      // The caller never learns this event id, so nobody could cancel it later: remove it now. Best effort, and
      // silent (need_notification=false) because nobody was invited. The original error is what gets thrown.
      // https://open.larksuite.com/document/server-docs/calendar-v4/calendar-event/delete.md
      // DELETE /open-apis/calendar/v4/calendars/:calendar_id/events/:event_id?need_notification=false
      await request("DELETE", eventPath({ provider: "lark", eventId, calendarId: calendar }), { token, query: { need_notification: "false" }, what: "remove the unfinished event" }).catch(() => undefined);
      throw e;
    }

    return { provider: "lark", eventId, calendarId: calendar };
  },

  // https://open.larksuite.com/document/server-docs/calendar-v4/free_busy/list.md
  // POST /open-apis/calendar/v4/freebusy/list?user_id_type=open_id  {time_min, time_max, user_id, include_external_calendar, only_busy}
  // (scope calendar:calendar:readonly). The answer holds start and end times only: no titles, no attendees.
  async busy(who, from, to): Promise<BusyWindow[]> {
    const token = await accessToken();
    const id = who.id ?? (who.email ? await organizerOpenId(token, who.email) : "");
    if (!id) throw new CalendarError("There is no Lark account to check.", "lark", undefined, ORGANIZER_UNKNOWN);
    const answer = await request("POST", "/open-apis/calendar/v4/freebusy/list", {
      token,
      query: { user_id_type: "open_id" },
      body: { time_min: from.toISOString(), time_max: to.toISOString(), user_id: id, include_external_calendar: true, only_busy: true },
      what: "read the recruiter's availability",
    });
    const windows = read(FreeBusyData, answer.data).freebusy_list.map((w) => ({ start: new Date(w.start_time), end: new Date(w.end_time) }));
    if (windows.some((w) => Number.isNaN(w.start.getTime()) || Number.isNaN(w.end.getTime()))) throw fail("Lark sent an answer we could not read.");
    return windows;
  },

  // https://open.larksuite.com/document/server-docs/calendar-v4/calendar-event/get.md
  // GET /open-apis/calendar/v4/calendars/:calendar_id/events/:event_id  -> data.event {status, start_time, end_time}
  // https://open.larksuite.com/document/server-docs/calendar-v4/calendar-event-attendee/list.md
  // GET .../events/:event_id/attendees?user_id_type=open_id -> data.items [{type, rsvp_status}]
  async inspect(event): Promise<EventStatus> {
    const token = await accessToken();
    const gone: EventStatus = { gone: true, recruiter: null, candidate: null };
    let found;
    try {
      found = read(EventData, (await request("GET", eventPath(event), { token, what: "read the calendar event" })).data).event;
    } catch (e) {
      if (e instanceof CalendarError && e.code !== undefined && EVENT_GONE_CODES.has(e.code)) return gone;
      throw e;
    }
    if (found.status === "cancelled") return gone;
    const answer = await request("GET", `${eventPath(event)}/attendees`, { token, query: { user_id_type: "open_id", page_size: "50" }, what: "read the invitation answers" });
    const items = read(AttendeesData, answer.data).items;
    const seconds = (t?: { timestamp: string }) => (t && /^\d+$/.test(t.timestamp) ? new Date(Number(t.timestamp) * 1000) : undefined);
    const user = items.find((i) => i.type === "user");
    const external = items.find((i) => i.type === "third_party");
    return { gone: false, start: seconds(found.start_time), end: seconds(found.end_time), recruiter: user ? rsvp(user.rsvp_status) : null, candidate: external ? rsvp(external.rsvp_status) : null };
  },

  async update(event, input) {
    const token = await accessToken();
    // https://open.larksuite.com/document/server-docs/calendar-v4/calendar-event/patch.md
    // PATCH /open-apis/calendar/v4/calendars/:calendar_id/events/:event_id (fields left out are not changed)
    await request("PATCH", eventPath(event), { token, body: eventFields(input), what: "update the calendar event" });
  },

  async cancel(event) {
    const token = await accessToken();
    // https://open.larksuite.com/document/server-docs/calendar-v4/calendar-event/delete.md
    // DELETE /open-apis/calendar/v4/calendars/:calendar_id/events/:event_id?need_notification=true
    try {
      await request("DELETE", eventPath(event), { token, query: { need_notification: "true" }, what: "cancel the calendar event" });
    } catch (e) {
      // Already gone is success. A bare 404 with another code (no bot ability, wrong calendar) is still a failure.
      const gone = e instanceof CalendarError && ((e.code !== undefined && EVENT_GONE_CODES.has(e.code)) || (e.status === 404 && e.code === undefined));
      if (!gone) throw e;
    }
  },
};
