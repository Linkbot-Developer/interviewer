import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { authenticate, startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { jobs, rateLimits } from "@/lib/db/schema";
import { createInvite } from "@/lib/invite";
import { tempDbFile } from "../helpers/app-db";
import { publishedJob } from "../helpers/interview";
import { jar } from "../helpers/next-request";
import { saltHash } from "../helpers/password";

export const ENV_EMAIL = "boss@example.com";
const ENV_PASSWORD = "bootstrap-password-1";
export const DAY = 86_400_000;

export let db: Db;

/** Registers hooks that open a fresh app database with the published job "job1" and a bootstrap recruiter, and reset cookies, rate limits, spies and timers around each test. */
export function useOpsWorld() {
  beforeAll(async () => {
    process.env.DATABASE_URL = `file:${tempDbFile("fix1-ops")}`;
    process.env.RECRUITER_EMAIL = ENV_EMAIL;
    process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
    process.env.SESSION_SECRET = "x".repeat(40);
    process.env.ALLOW_DEMO_MODE = "true";
    process.env.APP_URL = "http://localhost:3000";
    delete process.env.ANTHROPIC_API_KEY;
    (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
    db = await getDb();
    await db.insert(jobs).values(publishedJob("job1", { title: "Finance Lead", description: "Billing and reconciliation.", seniority: "Senior", lengthMinutes: 30 }, new Date()));
  });
  beforeEach(async () => {
    jar.clear();
    await db.delete(rateLimits);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
}

let seq = 0;
export const email = () => `fix${++seq}@example.com`;
export const invite = (extra: Partial<Parameters<typeof createInvite>[1]> = {}) => createInvite(db, { jobId: "job1", name: "Sam Lee", email: email(), ttlDays: 7, retentionDays: 30, ...extra });
export async function signIn() {
  const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
  await startSession(who!.email, who!.userId);
}
