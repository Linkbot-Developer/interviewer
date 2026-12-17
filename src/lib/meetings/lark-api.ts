// Lark Open API client: app credentials, the tenant access token, and one checked request per call.

import { z } from "zod";
import { envValue } from "@/lib/env";
import { callProvider, tokenCache } from "./http";
import { CalendarError } from "./types";

const DEFAULT_BASE = "https://open.larksuite.com";
const UNREADABLE = "Lark sent an answer we could not read.";

export const apiBase = () => (envValue("LARK_API_BASE") || DEFAULT_BASE).replace(/\/+$/, "");

export const fail = (message: string, status?: number, code?: number) => new CalendarError(message, "lark", status, code === undefined ? undefined : String(code));

const Envelope = z.looseObject({ code: z.number() });
const TokenBody = z.object({ tenant_access_token: z.string().min(1), expire: z.number().positive() });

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
export async function request(method: string, path: string, { token, query, body, what }: RequestOptions) {
  const url = `${apiBase()}${path}${query ? `?${new URLSearchParams(query)}` : ""}`;
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json; charset=utf-8";
  const res = await callProvider("lark", url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

  const envelope = Envelope.safeParse(await res.json().catch(() => undefined));
  if (!envelope.success) throw fail(res.ok ? UNREADABLE : explain(what, res.status, undefined), res.status);
  const { code } = envelope.data;
  if (!res.ok || code !== 0) throw fail(explain(what, res.status, code), res.status, code);
  return envelope.data;
}

export function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw fail(UNREADABLE);
  return parsed.data;
}

const tokens = new Map<string, ReturnType<typeof tokenCache>>();

/** Cache key for the current app and API host. */
export const appKey = () => `${apiBase()}|${envValue("LARK_APP_ID")}`;

/** The app's tenant access token, cached per app and API host. */
export function accessToken(): Promise<string> {
  const key = appKey();
  let cache = tokens.get(key);
  if (!cache) tokens.set(key, (cache = tokenCache()));
  return cache.get(async () => {
    const answer = await request("POST", "/open-apis/auth/v3/tenant_access_token/internal", {
      body: { app_id: envValue("LARK_APP_ID"), app_secret: envValue("LARK_APP_SECRET") },
      what: "sign in with the app credentials",
    });
    const t = read(TokenBody, answer);
    return { token: t.tenant_access_token, expiresInSec: t.expire };
  });
}
