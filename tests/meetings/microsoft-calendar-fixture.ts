import { vi } from "vitest";
import type { ScheduleInput } from "@/lib/meetings/types";
import { stubFetch, type Call } from "./fetch-stub";
import { isTokenCall, tokenResponse } from "./microsoft-fixture";

export const JOIN_URL = "https://interviews.example.com/i/private-token-123";
export const MAILBOX = "recruiter%2Bnorth%40agency.example.com";

export const input: ScheduleInput = {
  title: "Interview: Senior Accountant",
  description: `Join your interview: ${JOIN_URL}`,
  joinUrl: JOIN_URL,
  start: new Date("2027-01-10T09:00:00Z"),
  end: new Date("2027-01-10T09:45:00Z"),
  timeZone: "Asia/Singapore",
  candidate: { name: "Sam Candidate", email: "sam@example.com" },
  organizerEmail: "recruiter+north@agency.example.com",
  idempotencyKey: "invite-42",
};

type Responder = (call: Call) => Response;

export let calls: Call[] = [];

export function stubGraph(onGraph: Responder, onToken: Responder = tokenResponse) {
  calls = stubFetch((call) => (isTokenCall(call) ? onToken(call) : onGraph(call)));
}

export const graphCalls = () => calls.filter((c) => !isTokenCall(c));
export const tokenCalls = () => calls.filter(isTokenCall);

export let CalendarError: typeof import("@/lib/meetings/types").CalendarError;

/** Imports a fresh microsoftCalendar and the CalendarError class it throws. */
export async function load() {
  vi.resetModules();
  ({ CalendarError } = await import("@/lib/meetings/types"));
  return (await import("@/lib/meetings/microsoft")).microsoftCalendar;
}
