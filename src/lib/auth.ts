import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, count, eq, gt, isNull, lt, ne } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb, type Db } from "./db";
import { capabilities, servedOverHttps } from "./env";
import { triggerMaintenance } from "./maintenance-trigger";
import { sessions, users, type UserRole } from "./db/schema";
import { DEVICE_COOKIE, DEVICE_TTL_MS, RECRUITER_COOKIE, SESSION_TTL_MS, createDeviceValue, createSessionValue, verifyDeviceValue, verifySessionValue } from "./session-token";

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export type Identity = { email: string; role: UserRole; userId: string | null; name: string | null };

// A well-formed hash nobody has the password for. Checked when there is nothing real to
// compare against (unknown email, no env login), so every login costs one derivation.
const DUMMY_HASH = "6726e21356f5b38552ad50815af09a39:aaef7323df940135c4c32c720594c36612d334ab8238395ed334618120f5c3ddb1759fa19dd8d6227d562a68654068e60b71ccb7ea71e14adb9c5de5a8f6d9f1";
const HEX = /^(?:[0-9a-f]{2})+$/i;

/**
 * Compares a password with a stored "salt:hash" (hex, scrypt). Always runs scrypt once, even when
 * the stored value is missing or malformed, so the time taken does not reveal which case it was.
 * The async form runs off the event loop, so logins cannot stall live interviews.
 */
async function verifyPasswordHash(password: string, stored: string | undefined): Promise<boolean> {
  const [saltHex = "", hashHex = "", ...rest] = (stored ?? "").split(":");
  const usable = rest.length === 0 && HEX.test(saltHex) && HEX.test(hashHex) && hashHex.length <= 256;
  const [dummySalt = "", dummyHash = ""] = DUMMY_HASH.split(":");
  const expected = Buffer.from(usable ? hashHex : dummyHash, "hex");
  const given = await scryptAsync(password, Buffer.from(usable ? saltHex : dummySalt, "hex"), expected.length);
  return timingSafeEqual(given, expected) && usable;
}

/** Hashes a password in the same format as RECRUITER_PASSWORD_HASH and scripts/hash-password.mjs. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;
const COMMON_PASSWORDS = new Set([
  "password1234",
  "passwordpassword",
  "password12345",
  "123456789012",
  "1234567890123",
  "qwertyuiopas",
  "qwertyuiop12",
  "letmein12345",
  "welcome12345",
  "iloveyou1234",
  "administrator",
  "changemechangeme",
  "abcdefghijkl",
]);

/** Why a password is not acceptable for a staff account, or null. Minimum length is PASSWORD_MIN. */
export function passwordProblem(password: string, who: { email: string; name: string }): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  if (new Set(password).size < 5) return "Use a password with more different characters.";
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return "That password is too common.";
  const local = who.email.split("@")[0]?.trim().toLowerCase() ?? "";
  if (local.length >= 4 && lower.includes(local)) return "The password must not contain the email address.";
  const name = who.name.replace(/\s+/g, "").toLowerCase();
  if (name.length >= 4 && lower.includes(name)) return "The password must not contain the person's name.";
  return null;
}

/**
 * Checks a login. A matching enabled staff account wins; otherwise the env login
 * (RECRUITER_EMAIL / RECRUITER_PASSWORD_HASH) works as the bootstrap administrator.
 * Exactly one scrypt runs on every path, so an unknown email, a wrong password and a
 * disabled account cost the same time and give the same answer.
 */
export async function authenticate(email: string, password: string): Promise<Identity | null> {
  if (password.length > 1024) return null;
  const clean = email.trim().toLowerCase();
  const db = await getDb();
  const [user] = await db.select().from(users).where(eq(users.email, clean));
  const envEmail = process.env.RECRUITER_EMAIL?.trim().toLowerCase();
  const envHash = process.env.RECRUITER_PASSWORD_HASH?.trim();
  const passwordOk = await verifyPasswordHash(password, user ? user.passwordHash : envEmail && envHash ? envHash : undefined);
  if (!passwordOk) return null;
  if (user) return user.disabledAt ? null : { email: user.email, role: user.role, userId: user.id, name: user.name };
  return envEmail && clean === envEmail ? { email: envEmail, role: "admin", userId: null, name: null } : null;
}

/** True when the login is valid for a staff account or the bootstrap administrator. */
export async function verifyLogin(email: string, password: string): Promise<boolean> {
  return (await authenticate(email, password)) !== null;
}

/**
 * How many enabled administrators would remain if `exceptUserId` stopped being one: enabled admin
 * accounts other than that one, plus the bootstrap administrator while the env login is configured.
 */
export async function adminsRemaining(db: Pick<Db, "select">, exceptUserId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(users)
    .where(and(eq(users.role, "admin"), isNull(users.disabledAt), ne(users.id, exceptUserId)));
  return (row?.n ?? 0) + (capabilities().authConfigured ? 1 : 0);
}

/** Ends a person's open sessions, optionally keeping the one that made the change. */
export async function revokeUserSessions(db: Pick<Db, "update">, userId: string, exceptSessionId?: string) {
  const open = and(eq(sessions.userId, userId), isNull(sessions.revokedAt), exceptSessionId ? ne(sessions.id, exceptSessionId) : undefined);
  await db.update(sessions).set({ revokedAt: new Date() }).where(open);
}

export async function startSession(email: string, userId?: string | null): Promise<boolean> {
  const id = randomBytes(18).toString("base64url");
  const now = Date.now();
  const value = createSessionValue(email, id, now, userId);
  if (!value) return false;
  const db = await getDb();
  await db.insert(sessions).values({ id, email, userId: userId ?? null, createdAt: new Date(now), expiresAt: new Date(now + SESSION_TTL_MS) });
  (await cookies()).set(RECRUITER_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: servedOverHttps(),
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
  return true;
}

/** The id of a browser that has signed in successfully before, or null. */
export async function knownDevice(): Promise<string | null> {
  return verifyDeviceValue((await cookies()).get(DEVICE_COOKIE)?.value);
}

/** Marks this browser as known after a successful sign-in. Kept across sign-out on purpose. */
export async function rememberDevice() {
  const jar = await cookies();
  if (verifyDeviceValue(jar.get(DEVICE_COOKIE)?.value)) return;
  const value = createDeviceValue(randomBytes(18).toString("base64url"));
  if (!value) return;
  jar.set(DEVICE_COOKIE, value, { httpOnly: true, sameSite: "lax", secure: servedOverHttps(), path: "/", maxAge: DEVICE_TTL_MS / 1000 });
}

/** Signing out ends the session on the server, so a copied cookie stops working too. */
export async function endSession() {
  const jar = await cookies();
  const session = verifySessionValue(jar.get(RECRUITER_COOKIE)?.value);
  if (session) {
    const db = await getDb();
    await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, session.sessionId));
  }
  jar.delete(RECRUITER_COOKIE);
}

export type Recruiter = { email: string; role: UserRole; name: string | null; userId?: string; sessionId: string };

/**
 * The signed-in person, or null. A staff session is accepted only while its account exists and is
 * enabled, and the role is read from the database, so a change takes effect on the next request.
 * The bootstrap administrator (env login) has role "admin", no name and no userId.
 */
export async function getRecruiter(): Promise<Recruiter | null> {
  const session = verifySessionValue((await cookies()).get(RECRUITER_COOKIE)?.value);
  if (!session) return null;
  const db = await getDb();
  const [row] = await db
    .select({
      rowUserId: sessions.userId,
      userId: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      disabledAt: users.disabledAt,
    })
    .from(sessions)
    .leftJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, session.sessionId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())));
  if (!row) return null;
  if (session.userId) {
    if (row.rowUserId !== session.userId || !row.userId || !row.email || !row.role || row.disabledAt) return null;
    return { email: row.email, role: row.role, name: row.name, userId: row.userId, sessionId: session.sessionId };
  }
  if (row.rowUserId) return null; // the cookie does not name the account its session row belongs to
  return { email: session.email, role: "admin", name: null, sessionId: session.sessionId };
}

/** Use at the top of every protected page, action and route. */
export async function requireRecruiter(): Promise<Recruiter> {
  const who = await getRecruiter();
  if (!who) redirect("/login");
  // Reaches every dashboard page, action and route: the slow maintenance runs from here, after the response.
  triggerMaintenance("recruiter");
  return who;
}

export async function pruneSessions(db: Db, now = new Date()) {
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
}
