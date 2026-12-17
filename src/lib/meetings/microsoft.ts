// Outlook / Microsoft 365 calendar delivery through Microsoft Graph (app-only): a plain calendar event whose body carries the candidate's private /i/<token> link.

import { createHash } from "node:crypto";
import { envValue } from "@/lib/env";
import { callProvider, readJson, safeCode, tokenCache } from "./http";
import { CalendarError, type CalendarAdapter, type ScheduleInput, type ScheduledEvent } from "./types";

const PROVIDER = "microsoft" as const;
const REQUIRED = ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET"] as const;
const DEFAULT_GRAPH_BASE = "https://graph.microsoft.com";
const DEFAULT_LOGIN_BASE = "https://login.microsoftonline.com";
const LOCATION = "Online interview (link in the invitation)";

const tokens = tokenCache();
let tokenFor = "";

function base(name: string, fallback: string): string {
  return (envValue(name) || fallback).replace(/\/+$/, "");
}

function missing(): string[] {
  return REQUIRED.filter((name) => !envValue(name));
}

function failure(message: string, status: number, body: unknown): CalendarError {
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

async function fetchToken(): Promise<{ token: string; expiresInSec: number }> {
  const login = base("MS_LOGIN_BASE", DEFAULT_LOGIN_BASE);
  const graph = base("MS_GRAPH_BASE", DEFAULT_GRAPH_BASE);
  const res = await callProvider(PROVIDER, `${login}/${encodeURIComponent(envValue("MS_TENANT_ID"))}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: envValue("MS_CLIENT_ID"),
      client_secret: envValue("MS_CLIENT_SECRET"),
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
  const key = [base("MS_LOGIN_BASE", DEFAULT_LOGIN_BASE), base("MS_GRAPH_BASE", DEFAULT_GRAPH_BASE), envValue("MS_TENANT_ID"), envValue("MS_CLIENT_ID")].join("|");
  if (key !== tokenFor) {
    tokens.clear();
    tokenFor = key;
  }
  return tokens.get(fetchToken);
}

/** Absolute Graph v1.0 URL for a path (with query) on the configured cloud. */
export function graphUrl(path: string): string {
  return `${base("MS_GRAPH_BASE", DEFAULT_GRAPH_BASE)}/v1.0${path}`;
}

/**
 * Graph call with the bearer token; a 401 gets one retry with a fresh token.
 * Without a payload no body or content type is sent.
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

/** A GUID-shaped value (RFC 4122 v5 layout) derived from the idempotency key. */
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

  async update(event, input) {
    const res = await graph(eventPath(event), "PATCH", {
      subject: input.title,
      body: { contentType: "text", content: input.description },
      ...timing(input),
    });
    if (!res.ok) throw failure(graphMessage(res.status), res.status, await readJson(res));
  },

  async cancel(event) {
    const res = await graph(`${eventPath(event)}/cancel`, "POST", { comment: "Interview cancelled." });
    if (res.status === 404) return;
    if (!res.ok) throw failure(graphMessage(res.status), res.status, await readJson(res));
  },
};
