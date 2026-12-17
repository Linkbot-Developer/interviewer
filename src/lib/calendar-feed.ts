// A recruiter's private calendar feed link: only the token's hash is stored, and each person has one active link.
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { calendarFeeds, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { generateToken, hashToken, isTokenShaped } from "@/lib/invite";

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const activeFeedOf = (email: string) => and(eq(calendarFeeds.ownerEmail, normalizeEmail(email)), isNull(calendarFeeds.revokedAt));

export async function activeFeed(db: Db, email: string) {
  const [row] = await db.select().from(calendarFeeds).where(activeFeedOf(email)).limit(1);
  return row;
}

export async function revokeFeed(db: Db, email: string, now = new Date()) {
  await db.update(calendarFeeds).set({ revokedAt: now }).where(activeFeedOf(email));
}

/** A new feed link. Any earlier link of the same person stops working. */
export async function createFeed(db: Db, email: string, now = new Date()): Promise<string> {
  await revokeFeed(db, email, now);
  const token = generateToken();
  await db.insert(calendarFeeds).values({ id: newId(), ownerEmail: normalizeEmail(email), tokenHash: hashToken(token), createdAt: now });
  return token;
}

/** The email behind an active feed token whose owner may still sign in: an enabled staff account or the env administrator. */
export async function feedOwner(db: Db, token: string): Promise<string | null> {
  if (!isTokenShaped(token)) return null;
  const [feed] = await db.select().from(calendarFeeds).where(and(eq(calendarFeeds.tokenHash, hashToken(token)), isNull(calendarFeeds.revokedAt))).limit(1);
  if (!feed) return null;
  if (feed.ownerEmail === process.env.RECRUITER_EMAIL?.trim().toLowerCase()) return feed.ownerEmail;
  const [user] = await db.select({ id: users.id }).from(users).where(and(eq(users.email, feed.ownerEmail), isNull(users.disabledAt))).limit(1);
  return user ? feed.ownerEmail : null;
}
