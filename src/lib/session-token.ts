import { createHmac, timingSafeEqual } from "node:crypto";

// Signs and verifies the recruiter session cookie and the known-device cookie. No next/headers or database imports.

export const RECRUITER_COOKIE = "rec_session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const DEVICE_COOKIE = "rec_device";
export const DEVICE_TTL_MS = 180 * 24 * 60 * 60 * 1000;
const SECRET_MIN = 32;

type Payload = { e: string; x: number; s: string; f: string; u?: string };

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** HMAC-SHA256 of the body as base64url. */
export const sign = (body: string, key: string | Buffer) => createHmac("sha256", key).update(body).digest("base64url");
const signDevice = (id: string, secret: string) => sign(`device:${id}`, secret);
const secretValue = () => {
  const secret = process.env.SESSION_SECRET?.trim();
  return secret && secret.length >= SECRET_MIN ? secret : null;
};

/** A key for one purpose derived from SESSION_SECRET, or null when the secret is not set. */
export function purposeKey(purpose: string): Buffer | null {
  const secret = secretValue();
  return secret ? createHmac("sha256", secret).update(purpose).digest() : null;
}
const configuredEmail = () => process.env.RECRUITER_EMAIL?.trim().toLowerCase() ?? "";

/** A MAC of the configured recruiter email and password hash; it changes when either one changes. */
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

/** Checks signature and expiry, and for the bootstrap administrator (no user id) the credential fingerprint. */
export function verifySessionValue(value: string | undefined, now = Date.now()): { email: string; sessionId: string; userId?: string } | null {
  const secret = secretValue();
  if (!secret || !value) return null;
  const [body, mac] = value.split(".");
  if (!body || !mac) return null;
  if (!safeEqual(sign(body, secret), mac)) return null;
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

export function createDeviceValue(id: string): string | null {
  const secret = secretValue();
  if (!secret) return null;
  return `${id}.${signDevice(id, secret)}`;
}

export function verifyDeviceValue(value: string | undefined): string | null {
  const secret = secretValue();
  if (!secret || !value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null;
  return safeEqual(signDevice(id, secret), value.slice(dot + 1)) ? id : null;
}
