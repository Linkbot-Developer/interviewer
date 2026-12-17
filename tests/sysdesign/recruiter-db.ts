import { getDb } from "@/lib/db";
import { tempDbFile } from "../helpers/app-db";
import { saltHash } from "../helpers/password";

export const ENV_EMAIL = "boss@example.com";
export const ENV_PASSWORD = "bootstrap-password-1";

/** Points the app at a fresh file database whose bootstrap administrator is ENV_EMAIL, and opens it. */
export async function openRecruiterDb(prefix: string) {
  process.env.DATABASE_URL = `file:${tempDbFile(prefix)}`;
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
  process.env.SESSION_SECRET = "x".repeat(40);
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  return getDb();
}
