import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { getRecruiter } from "@/lib/auth";
import { appUrl, servedOverHttps, sessionSecretOk } from "@/lib/env";
import type { CalendarProvider } from "./types";

// The app's login can be shared by several people, so "who is using Lark" is a separate, per-device fact: a person
// signs in with Lark and the result (an id and a name) is remembered in a signed cookie that is tied to that
// device's app session. Signing out of the app ends it, so the next person on the same device starts clean.
// The cookie grants nothing: it only says whose calendar an invitation goes on.

const PURPOSE = "interviewer/lark-identity/v1";
export const LARK_ID_COOKIE = "lark_id";
export const LARK_STATE_COOKIE = "lark_state";
const IDENTITY_TTL_S = 30 * 24 * 3600;
const STATE_TTL_S = 10 * 60;
export const DEFAULT_NEXT = "/dashboard/interviews";

export type LarkPerson = { id: string; name: string };

type Sealed =
  | { k: "id"; sid: string; id: string; name: string; exp: number }
  | { k: "state"; sid: string; state: string; next: string; exp: number };

/** A key of its own: neither the session cookie key nor any receipt key can produce or accept these. */
function key(): Buffer | null {
  if (!sessionSecretOk()) return null;
  return createHmac("sha256", process.env.SESSION_SECRET!.trim()).update(PURPOSE).digest();
}

export function seal(payload: Sealed): string | null {
  const k = key();
  if (!k) return null;
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${createHmac("sha256", k).update(body).digest("base64url")}`;
}

export function unseal(token: string | undefined, now = Date.now()): Sealed | null {
  const k = key();
  if (!k || !token) return null;
  const [body, mac, ...rest] = token.split(".");
  if (!body || !mac || rest.length) return null;
  const want = createHmac("sha256", k).update(body).digest("base64url");
  if (mac.length !== want.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString()) as Sealed;
    return typeof p.exp === "number" && p.exp > now ? p : null;
  } catch {
    return null;
  }
}

/** Only a path on this site: never another host, never a protocol-relative link. */
export function safeNext(next: string | null | undefined): string {
  if (!next || next.length > 200 || !next.startsWith("/") || next.startsWith("//") || /[\\\u0000-\u001f]/.test(next)) return DEFAULT_NEXT;
  return next;
}

const cookieOptions = (maxAge: number) => ({ httpOnly: true, sameSite: "lax" as const, secure: servedOverHttps(), path: "/", maxAge });

/** Where Lark sends the person back to. The configured site address in production, never a request header. */
export const larkRedirectUri = (origin: string) => `${appUrl() ?? origin.replace(/\/+$/, "")}/api/lark/callback`;

/** Who this device is signed in as in Lark, or null. Valid only for the app session it was made in. */
export async function getLarkPerson(sessionId?: string): Promise<LarkPerson | null> {
  const sid = sessionId ?? (await getRecruiter())?.sessionId;
  if (!sid) return null;
  const p = unseal((await cookies()).get(LARK_ID_COOKIE)?.value);
  return p && p.k === "id" && p.sid === sid ? { id: p.id, name: p.name } : null;
}

export async function setLarkPerson(sessionId: string, person: LarkPerson): Promise<boolean> {
  const value = seal({ k: "id", sid: sessionId, id: person.id, name: person.name.slice(0, 120), exp: Date.now() + IDENTITY_TTL_S * 1000 });
  if (!value) return false;
  (await cookies()).set(LARK_ID_COOKIE, value, cookieOptions(IDENTITY_TTL_S));
  return true;
}

export async function clearLarkPerson(): Promise<void> {
  (await cookies()).set(LARK_ID_COOKIE, "", { ...cookieOptions(0), maxAge: 0 });
}

/** Starts a sign-in: returns the random state to send to Lark, remembered (with where to return to) for ten minutes. */
export async function beginConnect(sessionId: string, next: string): Promise<string | null> {
  const state = randomBytes(16).toString("hex");
  const value = seal({ k: "state", sid: sessionId, state, next: safeNext(next), exp: Date.now() + STATE_TTL_S * 1000 });
  if (!value) return null;
  (await cookies()).set(LARK_STATE_COOKIE, value, cookieOptions(STATE_TTL_S));
  return state;
}

/** Checks the state Lark sent back against the one remembered for this session. Returns where to go next, or null. */
export async function finishConnect(sessionId: string, state: string | null): Promise<string | null> {
  const jar = await cookies();
  const p = unseal(jar.get(LARK_STATE_COOKIE)?.value);
  jar.set(LARK_STATE_COOKIE, "", { ...cookieOptions(0), maxAge: 0 });
  if (!p || p.k !== "state" || p.sid !== sessionId || !state || p.state.length !== state.length) return null;
  return timingSafeEqual(Buffer.from(p.state), Buffer.from(state)) ? p.next : null;
}

/** The person an invitation should be made for on this request, when the calendar is Lark and they have connected. */
export async function currentOrganizer(provider: CalendarProvider | null): Promise<{ provider: "lark"; id: string; name: string } | undefined> {
  if (provider !== "lark") return undefined;
  const person = await getLarkPerson();
  return person ? { provider: "lark", id: person.id, name: person.name } : undefined;
}
