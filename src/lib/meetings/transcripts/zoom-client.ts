// Zoom API client for transcript import: Server-to-Server OAuth token, authorized GETs and transcript downloads.

import { z } from "zod";
import { readJson, tokenCache } from "@/lib/meetings/http";
import { TranscriptError, type TranscriptErrorKind, type TranscriptSegment } from "@/lib/meetings/transcript-types";
import { parseVtt } from "./parse";

const ENV_ACCOUNT = "ZOOM_ACCOUNT_ID";
const ENV_CLIENT = "ZOOM_CLIENT_ID";
const ENV_SECRET = "ZOOM_CLIENT_SECRET";

const TOKEN_URL = "https://zoom.us/oauth/token";
const DEFAULT_API_BASE = "https://api.zoom.us";
const TIMEOUT_MS = 15_000;

export const fail = (message: string, kind: TranscriptErrorKind, status?: number) => new TranscriptError(message, kind, "zoom", status);

/** The URL when it is https on Zoom's own hosts (and Zoom for Government), else null. */
export function zoomUrl(text: string): URL | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  return url.protocol === "https:" && /(^|\.)(zoom\.us|zoomgov\.com)$/i.test(url.hostname) ? url : null;
}

export const toDate = (value?: string): Date | null => {
  const t = value ? Date.parse(value) : NaN;
  return Number.isNaN(t) ? null : new Date(t);
};

/** Names of the Zoom environment variables that are not set. */
export function missingCredentials(): string[] {
  return [ENV_ACCOUNT, ENV_CLIENT, ENV_SECRET].filter((name) => !process.env[name]?.trim());
}

export function credentials() {
  if (missingCredentials().length > 0) throw fail("Zoom is not configured.", "not_configured");
  return { account: process.env[ENV_ACCOUNT]!.trim(), client: process.env[ENV_CLIENT]!.trim(), secret: process.env[ENV_SECRET]!.trim() };
}

const tokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive().optional(),
  api_url: z.string().optional(),
});

const cache = tokenCache();
let apiBase = DEFAULT_API_BASE;

/** fetch with a timeout; a network failure becomes a TranscriptError without the URL. */
async function call(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw fail(timedOut ? "Zoom did not answer in time." : "Could not reach Zoom.", "failed");
  }
}

async function requestToken(): Promise<{ token: string; expiresInSec: number }> {
  const { account, client, secret } = credentials();
  const res = await call(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${client}:${secret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ grant_type: "account_credentials", account_id: account }).toString(),
  });
  if (!res.ok) {
    throw fail("Zoom did not accept the app credentials. Check the account ID, client ID and client secret.", "failed", res.status);
  }
  const parsed = tokenResponse.safeParse(await readJson(res));
  if (!parsed.success) throw fail("Zoom returned an unexpected token response.", "failed");
  const { access_token, expires_in, api_url } = parsed.data;
  const cluster = api_url ? zoomUrl(api_url) : null;
  if (cluster) apiBase = cluster.origin;
  return { token: access_token, expiresInSec: expires_in ?? 3600 };
}

/** GET with the bearer token. A function target is given the API base, which is only known once a token was issued. */
export async function authorized(target: string | ((apiBase: string) => string)): Promise<Response> {
  const token = await cache.get(requestToken);
  const res = await call(typeof target === "string" ? target : target(apiBase), { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) cache.clear();
  return res;
}

/** The error for any status a caller does not handle itself. */
export function unexpected(res: Response): TranscriptError {
  if (res.status === 401) return fail("Zoom rejected the access token. The Zoom app may be missing a scope or may have been deactivated.", "failed", 401);
  if (res.status === 429) return fail("Zoom is limiting requests right now. Try again shortly.", "failed", 429);
  return fail("Zoom could not return the transcript.", "failed", res.status);
}

/** Downloads one transcript file and parses it as VTT, shifting every segment by `offsetMs`. */
export async function downloadTranscript(downloadUrl: string, offsetMs = 0): Promise<TranscriptSegment[]> {
  const url = zoomUrl(downloadUrl);
  if (!url) throw fail("Zoom returned an unexpected transcript link.", "failed");

  const res = await authorized(url.toString());
  if (res.status === 403) throw fail("Zoom did not allow downloading the transcript file.", "forbidden", 403);
  if (res.status === 404) throw fail("Zoom no longer has this transcript file.", "not_found", 404);
  if (!res.ok) throw unexpected(res);
  const text = await res.text();
  let segments: TranscriptSegment[];
  try {
    segments = parseVtt(text);
  } catch (e) {
    throw e instanceof TranscriptError ? fail(e.message, "failed") : fail("The Zoom transcript could not be read.", "failed");
  }
  return segments.map((s) => ({ ...s, startMs: s.startMs + offsetMs, endMs: s.endMs === undefined ? undefined : s.endMs + offsetMs }));
}
