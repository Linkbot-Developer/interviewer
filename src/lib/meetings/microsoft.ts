// Outlook / Microsoft 365 calendar delivery through Microsoft Graph (app-only).
// The event is a plain calendar event whose body carries the candidate's private
// /i/<token> link; it is not a Teams meeting (isOnlineMeeting: false).
// The app needs the Application permission Calendars.ReadWrite with admin consent.
// Limit it to the recruiter mailboxes with an Exchange Online application access
// policy / RBAC for Applications (see the Teams research report, S7).

import { createHash } from "node:crypto";
import { callProvider, tokenCache } from "./http";
import { CalendarError, type CalendarAdapter, type ScheduleInput, type ScheduledEvent } from "./types";

const PROVIDER = "microsoft" as const;
const REQUIRED = ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET"] as const;
const DEFAULT_GRAPH_BASE = "https://graph.microsoft.com";
const DEFAULT_LOGIN_BASE = "https://login.microsoftonline.com";
const LOCATION = "Online interview (link in the invitation)";

const tokens = tokenCache();
let tokenFor = "";

function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

function base(name: string, fallback: string): string {
  return (env(name) || fallback).replace(/\/+$/, "");
}

function missing(): string[] {
  return REQUIRED.filter((name) => !env(name));
}

/** Provider codes are short identifiers; anything else could carry personal data. */
function safeCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(value) ? value : undefined;
}

async function readJson(res: Response): Promise<unknown> {
  return res.json().catch(() => null);
}

function failure(message: string, status: number, body: unknown): CalendarError {
  // OAuth errors are `{ error: "invalid_client" }`; Graph errors are `{ error: { code } }`.
  const err = (body as { error?: unknown } | null)?.error;
  const code = safeCode(typeof err === "object" && err !== null ? (err as { code?: unknown }).code : err);
  return new CalendarError(message, PROVIDER, status, code);
}

function graphMessage(status: number): string {
  if (status === 401 || status === 403)
    return "Microsoft 365 refused access. Check the app's Calendars.ReadWrite permission and that the organizer's mailbox is allowed.";
  if (status === 404) return "Microsoft 365 could not find that mailbox or event.";
  if (status === 400) return "Microsoft 365 rejected the event details.";
  if (status === 429) return "Microsoft 365 is busy. Try again in a moment.";
  if (status >= 500) return "Microsoft 365 is temporarily unavailable. Try again in a moment.";
  return "Microsoft 365 could not complete the request.";
}

// https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow
// POST {login}/{tenant}/oauth2/v2.0/token, form-encoded, scope "{resource}/.default".
async function fetchToken(): Promise<{ token: string; expiresInSec: number }> {
  const login = base("MS_LOGIN_BASE", DEFAULT_LOGIN_BASE);
  const graph = base("MS_GRAPH_BASE", DEFAULT_GRAPH_BASE);
  const res = await callProvider(PROVIDER, `${login}/${encodeURIComponent(env("MS_TENANT_ID"))}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("MS_CLIENT_ID"),
      client_secret: env("MS_CLIENT_SECRET"),
      scope: `${graph}/.default`,
      grant_type: "client_credentials",
    }),
  });
  const body = await readJson(res);
  const token = (body as { access_token?: unknown } | null)?.access_token;
  if (!res.ok || typeof token !== "string" || !token) {
    throw failure("Could not sign in to Microsoft 365. Check the app's tenant, client id and secret.", res.status, body);
  }
  const expires = Number((body as { expires_in?: unknown }).expires_in);
  return { token, expiresInSec: Number.isFinite(expires) && expires > 0 ? expires : 3599 };
}

async function accessToken(): Promise<string> {
  const absent = missing();
  if (absent.length) {
    throw new CalendarError(`Microsoft 365 is not configured: set ${absent.join(", ")}.`, PROVIDER);
  }
  // A different app registration must not reuse another one's token.
  const key = [base("MS_LOGIN_BASE", DEFAULT_LOGIN_BASE), base("MS_GRAPH_BASE", DEFAULT_GRAPH_BASE), env("MS_TENANT_ID"), env("MS_CLIENT_ID")].join("|");
  if (key !== tokenFor) {
    tokens.clear();
    tokenFor = key;
  }
  return tokens.get(fetchToken);
}

/** Absolute Graph v1.0 URL for a path (with query) on the configured cloud. Shared with the transcript source. */
export function graphUrl(path: string): string {
  return `${base("MS_GRAPH_BASE", DEFAULT_GRAPH_BASE)}/v1.0${path}`;
}

/**
 * Graph call with the bearer token; a 401 (revoked or expired token) gets one retry with a fresh token.
 * Without a payload (GET) no body or content type is sent. Shared with the transcript source.
 */
export async function graph(path: string, method: string, payload?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const url = graphUrl(path);
  const send = async () =>
    callProvider(PROVIDER, url, {
      method,
      headers: {
        Authorization: `Bearer ${await accessToken()}`,
        ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  const res = await send();
  if (res.status !== 401) return res;
  tokens.clear();
  return send();
}

/** Graph wants UTC wall-clock time without an offset; sending zone "UTC" avoids IANA/Windows zone mapping. */
function utc(d: Date): { dateTime: string; timeZone: "UTC" } {
  return { dateTime: d.toISOString().slice(0, 19), timeZone: "UTC" };
}

function timing(input: ScheduleInput) {
  const start = input.start.getTime();
  const end = input.end.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new CalendarError("The interview needs a valid start and end time.", PROVIDER);
  }
  return { start: utc(input.start), end: utc(input.end) };
}

/** A GUID-shaped value (RFC 4122 v5 layout) derived from the idempotency key, so the key itself is not sent. */
function transactionId(idempotencyKey: string): string {
  const h = createHash("sha256").update(`interviewer:microsoft:${idempotencyKey}`).digest("hex");
  const variant = ((parseInt(h.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
}

const mailbox = (email: string) => `/users/${encodeURIComponent(email)}`;
const eventPath = (event: ScheduledEvent) => `${mailbox(event.calendarId)}/events/${encodeURIComponent(event.eventId)}`;

export const microsoftCalendar: CalendarAdapter = {
  provider: PROVIDER,
  label: "Outlook / Microsoft 365 Calendar",
  missing,

  // https://learn.microsoft.com/en-us/graph/api/user-post-events?view=graph-rest-1.0
  // POST /users/{id | userPrincipalName}/events -> 201 with the event. The server emails
  // invitations to attendees (not configurable). transactionId is the documented optional
  // value that "reduces unnecessary retries on the server"; the page does not say what a
  // repeated id returns, so it lowers duplicate risk but is not a guarantee.
  async schedule(input) {
    const res = await graph(mailbox(input.organizerEmail) + "/events", "POST", {
      subject: input.title,
      body: { contentType: "text", content: input.description },
      ...timing(input),
      location: { displayName: LOCATION },
      attendees: [{ emailAddress: { address: input.candidate.email, name: input.candidate.name }, type: "required" }],
      isOnlineMeeting: false,
      allowNewTimeProposals: false,
      transactionId: transactionId(input.idempotencyKey),
    });
    const body = await readJson(res);
    if (!res.ok) throw failure(graphMessage(res.status), res.status, body);
    const id = (body as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !id) {
      throw new CalendarError("Microsoft 365 answered without an event id.", PROVIDER, res.status);
    }
    return { provider: PROVIDER, eventId: id, calendarId: input.organizerEmail };
  },

  // https://learn.microsoft.com/en-us/graph/api/event-update?view=graph-rest-1.0
  // PATCH /users/{id | userPrincipalName}/events/{id} -> 200. The page documents attendee
  // notification only for `attendees` changes; for time, subject and body it says nothing,
  // so whether attendees are re-notified must be checked on a live tenant. The "keep the
  // meeting blob when changing body" warning does not apply: this event is not an online meeting.
  async update(event, input) {
    const res = await graph(eventPath(event), "PATCH", {
      subject: input.title,
      body: { contentType: "text", content: input.description },
      ...timing(input),
    });
    if (!res.ok) throw failure(graphMessage(res.status), res.status, await readJson(res));
  },

  // https://learn.microsoft.com/en-us/graph/api/event-cancel?view=graph-rest-1.0
  // POST /users/{id | userPrincipalName}/events/{id}/cancel with an optional `comment` ->
  // 202. Organizer only; sends the cancellation to attendees and moves the event to
  // Deleted Items. 404 means it is already gone, which is the state we want.
  async cancel(event) {
    const res = await graph(`${eventPath(event)}/cancel`, "POST", { comment: "Interview cancelled." });
    if (res.status === 404) return;
    if (!res.ok) throw failure(graphMessage(res.status), res.status, await readJson(res));
  },
};
