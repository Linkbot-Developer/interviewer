import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, expect } from "vitest";
import { authenticate, startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { auditLog, sessions, users } from "@/lib/db/schema";
import { tempDbFile } from "../helpers/app-db";
import { jar } from "../helpers/next-request";
import { saltHash } from "../helpers/password";

export const ENV_EMAIL = "boss@example.com";
export const ENV_PASSWORD = "bootstrap-password-1";
export const GOOD = "correct horse battery staple";

export let db: Db;

/** Opens a fresh database for the file; before each test restores the bootstrap login and empties users, sessions and the audit log. */
export function useIdentityDb() {
  let envHash = "";
  beforeAll(async () => {
    envHash = saltHash(ENV_PASSWORD);
    process.env.DATABASE_URL = `file:${tempDbFile("identity")}`;
    (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
    db = await getDb();
  });
  beforeEach(async () => {
    process.env.RECRUITER_EMAIL = ENV_EMAIL;
    process.env.RECRUITER_PASSWORD_HASH = envHash;
    process.env.SESSION_SECRET = "x".repeat(40);
    jar.clear();
    await db.delete(sessions);
    await db.delete(users);
    await db.delete(auditLog);
  });
}

export async function seedUser(email: string, role: "admin" | "recruiter" = "recruiter", password = GOOD, name = "Person") {
  const id = `u_${email}`;
  await db.insert(users).values({ id, email, name, passwordHash: saltHash(password), role, createdAt: new Date(), createdBy: ENV_EMAIL, passwordChangedAt: new Date() });
  return id;
}

export async function signInAs(email: string, password = GOOD) {
  jar.clear();
  const who = await authenticate(email, password);
  expect(who).not.toBeNull();
  await startSession(who!.email, who!.userId);
  return who!;
}

export const signInEnv = () => signInAs(ENV_EMAIL, ENV_PASSWORD);

export const userRow = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;
