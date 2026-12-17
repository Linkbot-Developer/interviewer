import { CalendarError, type CalendarProvider } from "./types";

/** fetch with a timeout. Network failures become a CalendarError without the URL. */
export async function callProvider(provider: CalendarProvider, url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 10_000, ...rest } = init;
  try {
    return await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new CalendarError(timedOut ? "The calendar service did not answer in time." : "Could not reach the calendar service.", provider);
  }
}

/** The response body as JSON, or null when it is not JSON. */
export const readJson = (res: Response): Promise<unknown> => res.json().catch(() => null);

/** The value when it is a short provider error code, otherwise undefined. */
export const safeCode = (value: unknown): string | undefined => (typeof value === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(value) ? value : undefined);

/** Caches an access token in this process until five minutes before it expires, or half its lifetime for short tokens. */
export function tokenCache() {
  let value: { token: string; until: number } | null = null;
  return {
    async get(fetchToken: () => Promise<{ token: string; expiresInSec: number }>): Promise<string> {
      if (value && value.until > Date.now()) return value.token;
      const t = await fetchToken();
      value = { token: t.token, until: Date.now() + Math.max(30, Math.min(t.expiresInSec - 300, t.expiresInSec / 2)) * 1000 };
      return t.token;
    },
    clear() {
      value = null;
    },
  };
}
