// Lark Calendar adapter and "Connect Lark" sign-in. The app creates events on its own primary calendar
// (or LARK_CALENDAR_ID), with the candidate's private link as the event's meeting link.

import { createHash } from "node:crypto";
import { z } from "zod";
import { envValue } from "@/lib/env";
import { accessToken, apiBase, appKey, fail, read, request } from "./lark-api";
import { CalendarError, ORGANIZER_UNKNOWN, type BusyWindow, type CalendarAdapter, type EventStatus, type Rsvp, type ScheduledEvent, type ScheduleInput } from "./types";

const REQUIRED_ENV = ["LARK_APP_ID", "LARK_APP_SECRET"] as const;

const EVENT_GONE_CODES = new Set(["193001", "193003"]);

const enc = encodeURIComponent;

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

const primaryCalendars = new Map<string, string>();

/** LARK_CALENDAR_ID, or the app's own primary calendar, cached per app. */
async function calendarId(token: string): Promise<string> {
  const configured = envValue("LARK_CALENDAR_ID");
  if (configured) return configured;
  const key = appKey();
  const cached = primaryCalendars.get(key);
  if (cached) return cached;
  const answer = await request("POST", "/open-apis/calendar/v4/calendars/primary", { token, what: "find the app's calendar" });
  const id = read(PrimaryData, answer.data).calendars[0].calendar.calendar_id;
  primaryCalendars.set(key, id);
  return id;
}

/** The Lark open_id of the user with this email. Throws ORGANIZER_UNKNOWN when nobody matches. */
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

/** Fields shared by create and patch. */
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

/** A 64-character key, stable across retries of one invite. */
const idempotencyKey = (key: string) => createHash("sha256").update(`interviewer:lark:${key}`).digest("hex");

const eventPath = (event: ScheduledEvent) => `/open-apis/calendar/v4/calendars/${enc(event.calendarId)}/events/${enc(event.eventId)}`;

const isGoneCode = (e: unknown) => e instanceof CalendarError && e.code !== undefined && EVENT_GONE_CODES.has(e.code);

/** The Lark sign-in page URL, on the "accounts" host next to the API host. */
export function larkAuthorizeUrl(state: string, redirectUri: string): string {
  const query = new URLSearchParams({ client_id: envValue("LARK_APP_ID"), redirect_uri: redirectUri, response_type: "code", state });
  return `${apiBase().replace("//open.", "//accounts.")}/open-apis/authen/v1/authorize?${query}`;
}

/** Trades the one-time sign-in code for the person's open_id and name. The user access token is used once and not kept. */
export async function larkPersonFromCode(code: string, redirectUri: string): Promise<{ openId: string; name: string }> {
  const granted = await request("POST", "/open-apis/authen/v2/oauth/token", {
    body: { grant_type: "authorization_code", client_id: envValue("LARK_APP_ID"), client_secret: envValue("LARK_APP_SECRET"), code, redirect_uri: redirectUri },
    what: "sign you in",
  });
  const { access_token } = read(OAuthToken, granted);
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

const seconds = (t?: { timestamp: string }) => (t && /^\d+$/.test(t.timestamp) ? new Date(Number(t.timestamp) * 1000) : undefined);

export const larkCalendar: CalendarAdapter = {
  provider: "lark",
  label: "Lark Calendar",

  missing: () => REQUIRED_ENV.filter((name) => !envValue(name)),

  async schedule(input) {
    const token = await accessToken();
    const calendar = await calendarId(token);
    const organizer = input.organizerId ?? (await organizerOpenId(token, input.organizerEmail));

    const created = await request("POST", `/open-apis/calendar/v4/calendars/${enc(calendar)}/events`, {
      token,
      query: { idempotency_key: idempotencyKey(input.idempotencyKey) },
      body: { ...eventFields(input), visibility: "private", attendee_ability: "none" },
      what: "create the calendar event",
    });
    const eventId = read(CreatedData, created.data).event.event_id;
    const path = eventPath({ provider: "lark", eventId, calendarId: calendar });

    try {
      await request("POST", `${path}/attendees`, {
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
      await request("DELETE", path, { token, query: { need_notification: "false" }, what: "remove the unfinished event" }).catch(() => undefined);
      throw e;
    }

    return { provider: "lark", eventId, calendarId: calendar };
  },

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

  async inspect(event): Promise<EventStatus> {
    const token = await accessToken();
    const gone: EventStatus = { gone: true, recruiter: null, candidate: null };
    let found;
    try {
      found = read(EventData, (await request("GET", eventPath(event), { token, what: "read the calendar event" })).data).event;
    } catch (e) {
      if (isGoneCode(e)) return gone;
      throw e;
    }
    if (found.status === "cancelled") return gone;
    const answer = await request("GET", `${eventPath(event)}/attendees`, { token, query: { user_id_type: "open_id", page_size: "50" }, what: "read the invitation answers" });
    const items = read(AttendeesData, answer.data).items;
    const user = items.find((i) => i.type === "user");
    const external = items.find((i) => i.type === "third_party");
    return { gone: false, start: seconds(found.start_time), end: seconds(found.end_time), recruiter: user ? rsvp(user.rsvp_status) : null, candidate: external ? rsvp(external.rsvp_status) : null };
  },

  async update(event, input) {
    const token = await accessToken();
    await request("PATCH", eventPath(event), { token, body: eventFields(input), what: "update the calendar event" });
  },

  /** Deletes the event. An event Lark reports as gone, or a bare 404 without a code, counts as cancelled. */
  async cancel(event) {
    const token = await accessToken();
    try {
      await request("DELETE", eventPath(event), { token, query: { need_notification: "true" }, what: "cancel the calendar event" });
    } catch (e) {
      const gone = isGoneCode(e) || (e instanceof CalendarError && e.status === 404 && e.code === undefined);
      if (!gone) throw e;
    }
  },
};
