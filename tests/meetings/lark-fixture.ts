import { expect, vi } from "vitest";
import type { CalendarAdapter, CalendarError as CalendarErrorClass, ScheduleInput, ScheduledEvent } from "@/lib/meetings/types";
import { json, stubFetch, type Call } from "./fetch-stub";

export type Reply = (call: Call) => Response;

export const APP_ID = "cli_test_app";
export const APP_SECRET = "app-secret-do-not-leak";
export const TOKEN = "t-tenant-token-do-not-leak";
export const BASE = "https://open.larksuite.com";
export const TOKEN_ROUTE = "POST /open-apis/auth/v3/tenant_access_token/internal";

export const ok = (data: unknown = {}) => json(200, { code: 0, msg: "success", data });
export const routeOf = (call: Call) => `${call.method} ${new URL(call.url).pathname}`;
export const bodyJson = (call: Call): unknown => (call.body === undefined ? undefined : JSON.parse(call.body));

/** Reloads the modules, emptying the token cache, and sets the Lark app credentials. */
export function resetLark() {
  vi.resetModules();
  vi.stubEnv("LARK_APP_ID", APP_ID);
  vi.stubEnv("LARK_APP_SECRET", APP_SECRET);
  vi.stubEnv("LARK_API_BASE", "");
}

export let calls: Call[] = [];

/** Answers Lark from `table` by "METHOD /path", ignoring the query, and the sign-in route with a tenant token unless `table` replaces it. An unrouted request fails the test. */
export function stubLark(table: Record<string, Reply>) {
  const routes: Record<string, Reply> = { [TOKEN_ROUTE]: () => json(200, { code: 0, msg: "ok", tenant_access_token: TOKEN, expire: 7200 }), ...table };
  calls = stubFetch((call) => {
    const reply = routes[routeOf(call)];
    if (!reply) throw new Error(`unrouted fetch: ${routeOf(call)}`);
    return reply(call);
  });
}

export const JOIN_URL = "https://app.example.com/i/secret-token-123";
export const JOIN_URL_WITH_QUERY = "https://app.example.com/i/secret-token-123?lang=id";
export const CALENDAR = "larksuite.com_abc123@group.calendar.larksuite.com";
export const CALENDAR_ENC = "larksuite.com_abc123%40group.calendar.larksuite.com";
export const EVENT = "evt-0001_0";
export const EVENTS = `/open-apis/calendar/v4/calendars/${CALENDAR_ENC}/events`;
export const EVENT_PATH = `${EVENTS}/${EVENT}`;
export const USER_LOOKUP_ROUTE = "POST /open-apis/contact/v3/users/batch_get_id";

export const input: ScheduleInput = {
  title: "Interview: Senior Accountant",
  description: `Your private interview link: ${JOIN_URL}`,
  joinUrl: JOIN_URL,
  joinLabel: "Join the AI interview",
  start: new Date("2026-12-20T02:00:00Z"),
  end: new Date("2026-12-20T02:30:00Z"),
  timeZone: "Asia/Singapore",
  candidate: { name: "Dewi Lestari", email: "dewi@example.com" },
  organizerEmail: "recruiter@agency.example",
  idempotencyKey: "invite-42",
};
export const stored: ScheduledEvent = { provider: "lark", eventId: EVENT, calendarId: CALENDAR };

const calendarRoutes: Record<string, Reply> = {
  "POST /open-apis/calendar/v4/calendars/primary": () => ok({ calendars: [{ calendar: { calendar_id: CALENDAR, type: "primary", role: "owner" }, user_id: "ou_bot" }] }),
  [USER_LOOKUP_ROUTE]: () => ok({ user_list: [{ user_id: "ou_recruiter", email: "recruiter@agency.example" }] }),
  [`POST ${EVENTS}`]: () => ok({ event: { event_id: EVENT, organizer_calendar_id: CALENDAR } }),
  [`POST ${EVENT_PATH}/attendees`]: () => ok({ attendees: [] }),
  [`PATCH ${EVENT_PATH}`]: () => ok(),
  [`DELETE ${EVENT_PATH}`]: () => ok(),
};

export const stubCalendar = (overrides: Record<string, Reply> = {}) => stubLark({ ...calendarRoutes, ...overrides });

export let lark: CalendarAdapter;
export let CalendarError: typeof CalendarErrorClass;

export async function loadLarkCalendar() {
  resetLark();
  vi.stubEnv("LARK_CALENDAR_ID", "");
  ({ larkCalendar: lark } = await import("@/lib/meetings/lark"));
  ({ CalendarError } = await import("@/lib/meetings/types"));
}

export const find = (method: string, pathEnd: string) => calls.filter((c) => c.method === method && new URL(c.url).pathname.endsWith(pathEnd));

/** Awaits the promise and returns the CalendarError it rejects with. */
export async function failure(p: Promise<unknown>): Promise<CalendarErrorClass> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(CalendarError);
  return e as CalendarErrorClass;
}

export function expectNoLeak(e: Error) {
  for (const secret of [APP_SECRET, TOKEN, JOIN_URL, "secret-token-123", "Bearer"]) expect(e.message).not.toContain(secret);
}
