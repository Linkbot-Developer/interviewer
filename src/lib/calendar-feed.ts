import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { calendarFeeds, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { generateToken, hashToken } from "@/lib/invite";

// A recruiter's private calendar feed link. Only the token's hash is stored; one active link per person.

const norm = (email: string) => email.trim().toLowerCase();

/** The owner's active feed, if any. */
export async function activeFeed(db: Db, email: string) {
  const [row] = await db.select().from(calendarFeeds).where(and(eq(calendarFeeds.ownerEmail, norm(email)), isNull(calendarFeeds.revokedAt))).limit(1);
  return row;
}

/** Turns the feed off. Safe to run twice. */
export async function revokeFeed(db: Db, email: string, now = new Date()) {
  await db.update(calendarFeeds).set({ revokedAt: now }).where(and(eq(calendarFeeds.ownerEmail, norm(email)), isNull(calendarFeeds.revokedAt)));
}

/** A new feed link. Any earlier link of the same person stops working. */
export async function createFeed(db: Db, email: string, now = new Date()): Promise<string> {
  await revokeFeed(db, email, now);
  const token = generateToken();
  await db.insert(calendarFeeds).values({ id: newId(), ownerEmail: norm(email), tokenHash: hashToken(token), createdAt: now });
  return token;
}

/**
 * The email behind a feed token, while the feed is active and its owner may still sign in: an enabled staff account,
 * or the bootstrap administrator while the env login names them.
 */
export async function feedOwner(db: Db, token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [feed] = await db.select().from(calendarFeeds).where(and(eq(calendarFeeds.tokenHash, hashToken(token)), isNull(calendarFeeds.revokedAt))).limit(1);
  if (!feed) return null;
  if (feed.ownerEmail === process.env.RECRUITER_EMAIL?.trim().toLowerCase()) return feed.ownerEmail;
  const [user] = await db.select({ id: users.id }).from(users).where(and(eq(users.email, feed.ownerEmail), isNull(users.disabledAt))).limit(1);
  return user ? feed.ownerEmail : null;
}
