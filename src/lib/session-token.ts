import { createHmac, timingSafeEqual } from "node:crypto";

// Signed recruiter session value: base64url(JSON payload) + "." + HMAC-SHA256.
// Kept free of next/headers and the database so the proxy can import it.
// The payload carries a fingerprint of the configured email and password hash,
// so changing either one invalidates every session issued before. That binds the
// bootstrap administrator (the env login). A session for a staff account carries
// the user id ("u") instead: it is checked against the users table, not the env.

export const RECRUITER_COOKIE = "rec_session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SECRET_MIN = 32;

type Payload = { e: string; x: number; s: string; f: string; u?: string };

const sign = (body: string, secret: string) => createHmac("sha256", secret).update(body).digest("base64url");
const secretValue = () => {
  const secret = process.env.SESSION_SECRET?.trim();
  return secret && secret.length >= SECRET_MIN ? secret : null;
};
const configuredEmail = () => process.env.RECRUITER_EMAIL?.trim().toLowerCase() ?? "";

function fingerprint(secret: string): string {
  return sign(`${configuredEmail()}|${process.env.RECRUITER_PASSWORD_HASH?.trim() ?? ""}`, secret).slice(0, 22);
}

export function createSessionValue(email: string, sessionId: string, now = Date.now(), userId?: string | null): string | null {
  const secret = secretValue();
  if (!secret) return null;
  const payload: Payload = { e: email, x: now + SESSION_TTL_MS, s: sessionId, f: fingerprint(secret), ...(userId ? { u: userId } : {}) };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

/**
 * Checks signature and expiry, and for the bootstrap administrator the credential fingerprint.
 * Revocation, and whether a staff account still exists and is enabled, are checked against the
 * database by getRecruiter().
 */
export function verifySessionValue(value: string | undefined, now = Date.now()): { email: string; sessionId: string; userId?: string } | null {
  const secret = secretValue();
  if (!secret || !value) return null;
  const [body, mac] = value.split(".");
  if (!body || !mac) return null;
  const expected = Buffer.from(sign(body, secret));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<Payload>;
    if (typeof payload.e !== "string" || typeof payload.x !== "number" || typeof payload.s !== "string" || typeof payload.f !== "string") return null;
    if (payload.u !== undefined && (typeof payload.u !== "string" || !payload.u)) return null;
    if (payload.x < now) return null;
    if (payload.u) return { email: payload.e, sessionId: payload.s, userId: payload.u };
    if (payload.e !== configuredEmail() || payload.f !== fingerprint(secret)) return null;
    return { email: payload.e, sessionId: payload.s };
  } catch {
    return null;
  }
}

export const DEVICE_COOKIE = "rec_device";
export const DEVICE_TTL_MS = 180 * 24 * 60 * 60 * 1000;

/**
 * A "known device" marker, issued only after a successful sign-in. It carries no
 * access: it only gives that browser its own sign-in attempt budget, so a flood of
 * wrong passwords from elsewhere cannot lock out a browser that has signed in before.
 */
export function createDeviceValue(id: string): string | null {
  const secret = secretValue();
  if (!secret) return null;
  return `${id}.${sign(`device:${id}`, secret)}`;
}

export function verifyDeviceValue(value: string | undefined): string | null {
  const secret = secretValue();
  if (!secret || !value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null;
  const want = Buffer.from(sign(`device:${id}`, secret));
  const got = Buffer.from(value.slice(dot + 1));
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}
