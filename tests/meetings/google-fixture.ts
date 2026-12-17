import { generateKeyPairSync } from "node:crypto";
import { vi } from "vitest";
import type { CalendarError as CalendarErrorClass, ScheduleInput } from "@/lib/meetings/types";
import { json, stubFetch, type Call } from "./fetch-stub";

export const SA_EMAIL = "interviewer@project.iam.gserviceaccount.com";
export const ORGANIZER = "recruiter@agency.example";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";

const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const PEM = keyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
export const publicKey = keyPair.publicKey;

export function stubGoogleEnv() {
  vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL", SA_EMAIL);
  vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY", PEM);
}

export const JOIN_URL = "https://app.example.com/i/secret-token-123";

export const input: ScheduleInput = {
  title: "Interview: Senior Accountant",
  description: `Your private interview link: ${JOIN_URL}`,
  joinUrl: JOIN_URL,
  start: new Date("2027-01-10T02:00:00Z"),
  end: new Date("2027-01-10T02:45:00Z"),
  timeZone: "Asia/Singapore",
  candidate: { name: "Dewi Lestari", email: "dewi@example.com" },
  organizerEmail: ORGANIZER,
  idempotencyKey: "invite-42",
};

export let calls: Call[] = [];
export const api: { status: number; body: unknown } = { status: 200, body: null };
let tokenCounter = 0;

/** Answers with `override` when it returns a response, else the token endpoint with token-1, token-2, ..., else `api`. */
export function stubGoogle(override: (call: Call) => Response | undefined = () => undefined) {
  calls = stubFetch((call) => {
    const custom = override(call);
    if (custom) return custom;
    if (call.url === TOKEN_URL) return json(200, { access_token: `token-${++tokenCounter}`, expires_in: 3599, token_type: "Bearer" });
    return json(api.status, api.body);
  });
}

export function resetGoogle() {
  api.status = 200;
  api.body = { id: "ignored" };
  tokenCounter = 0;
  stubGoogleEnv();
  stubGoogle();
}

export let CalendarError: typeof CalendarErrorClass;

/** Returns a freshly loaded Google calendar adapter, with an empty token cache. */
export async function load() {
  vi.resetModules();
  ({ CalendarError } = await import("@/lib/meetings/types"));
  return (await import("@/lib/meetings/google")).googleCalendar;
}

export const at = <T,>(list: T[], index = 0): T => {
  const item = list[index];
  if (item === undefined) throw new Error(`expected an entry at index ${index}`);
  return item;
};
export const apiCalls = () => calls.filter((c) => !c.url.startsWith("https://oauth2.googleapis.com"));
export const tokenCalls = () => calls.filter((c) => c.url.startsWith("https://oauth2.googleapis.com"));
