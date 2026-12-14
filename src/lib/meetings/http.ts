import { CalendarError, type CalendarProvider } from "./types";

/** fetch with a timeout. Network failures become a CalendarError without the URL (it may carry ids). */
export async function callProvider(provider: CalendarProvider, url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 10_000, ...rest } = init;
  try {
    return await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new CalendarError(timedOut ? "The calendar service did not answer in time." : "Could not reach the calendar service.", provider);
  }
}

/** Caches an access token in this process until shortly before it expires. */
export function tokenCache() {
  let value: { token: string; until: number } | null = null;
  return {
    async get(fetchToken: () => Promise<{ token: string; expiresInSec: number }>): Promise<string> {
      if (value && value.until > Date.now()) return value.token;
      const t = await fetchToken();
      // Renew five minutes early (or at half-life for short tokens).
      value = { token: t.token, until: Date.now() + Math.max(30, Math.min(t.expiresInSec - 300, t.expiresInSec / 2)) * 1000 };
      return t.token;
    },
    clear() {
      value = null;
    },
  };
}
