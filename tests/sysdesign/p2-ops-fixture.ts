import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { authenticate, startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { candidates, jobs, rateLimits } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite, sessionCookieValue, CANDIDATE_COOKIE } from "@/lib/invite";
import { tempDbFile } from "../helpers/app-db";
import { afterState, jar } from "../helpers/next-request";
import { saltHash } from "../helpers/password";

export const ENV_EMAIL = "boss@example.com";
const ENV_PASSWORD = "bootstrap-password-1";
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export let db: Db;

export async function insertJob(id: string, title: string, description: string) {
  const now = new Date();
  const input = { title, description, seniority: "Senior", lengthMinutes: 30 };
  await db.insert(jobs).values({ id, ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: now, updatedAt: now }).onConflictDoNothing();
}

/** Opens a fresh database holding the published job "job1"; before each test empties the cookie jar, the after() callbacks and the limiter rows. */
export function useOpsDb() {
  beforeAll(async () => {
    process.env.DATABASE_URL = `file:${tempDbFile("p2-ops")}`;
    process.env.RECRUITER_EMAIL = ENV_EMAIL;
    process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
    process.env.SESSION_SECRET = "x".repeat(40);
    process.env.ALLOW_DEMO_MODE = "true";
    delete process.env.ANTHROPIC_API_KEY;
    (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
    db = await getDb();
    await insertJob("job1", "Finance Lead", "Billing and reconciliation.");
  });
  beforeEach(async () => {
    jar.clear();
    afterState.callbacks = [];
    afterState.throws = false;
    await db.delete(rateLimits);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
}

let seq = 0;
export const email = () => `person${++seq}@example.com`;

export async function invite(extra: Partial<Parameters<typeof createInvite>[1]> = {}) {
  return createInvite(db, { jobId: "job1", name: "Sam Lee", email: email(), ttlDays: 7, retentionDays: 30, ...extra });
}

/** An invite whose link has been used, with the candidate's session cookie in the jar. */
export async function startedCandidate(opts: { lastSeen?: Date } = {}) {
  const { candidate, token } = await invite();
  const res = await consumeInvite(db, token, { state: initialState() });
  if (!res.ok) throw new Error("could not start");
  if (opts.lastSeen) await db.update(candidates).set({ lastSeenAt: opts.lastSeen }).where(eq(candidates.id, candidate.id));
  jar.set(CANDIDATE_COOKIE, sessionCookieValue(candidate.id, res.sessionKey));
  return { id: candidate.id, token, sessionKey: res.sessionKey };
}

export const lease = (scope: string) => db.select().from(rateLimits).where(eq(rateLimits.key, `maintenance:lease:${scope}`));

export async function signInEnv() {
  const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
  await startSession(who!.email, who!.userId);
}
