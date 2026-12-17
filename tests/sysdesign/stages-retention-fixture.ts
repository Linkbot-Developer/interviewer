import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { getDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, rateLimits, settings } from "@/lib/db/schema";
import { generateToken, hashToken } from "@/lib/invite";
import type { StageDef } from "@/lib/stages/types";
import { tempDbFile } from "../helpers/app-db";
import { publishedJob } from "../helpers/interview";
import { jar } from "../helpers/next-request";
import { saltHash } from "../helpers/password";

export const ENV_EMAIL = "boss@example.com";
export const ENV_PASSWORD = "bootstrap-password-1";
export const H = 3_600_000;
export const D = 24 * H;
export const PLAN: StageDef[] = [
  { id: "a", title: "Screen", roundIds: ["x"], kind: "ai", lengthMin: 20 },
  { id: "b", title: "Deep dive", roundIds: ["y"], kind: "ai", lengthMin: 30 },
  { id: "c", title: "Final", roundIds: ["z"], kind: "ai", lengthMin: 20 },
];

export let db: Db;
let seq = 0;

/** Registers hooks that open a temp-file app database with "job1" and 30-day retention, and clear cookies and rate limits before each test. */
export function useRetentionDb() {
  beforeAll(async () => {
    process.env.DATABASE_URL = `file:${tempDbFile("stages-retention")}`;
    process.env.RECRUITER_EMAIL = ENV_EMAIL;
    process.env.RECRUITER_PASSWORD_HASH = saltHash(ENV_PASSWORD);
    process.env.SESSION_SECRET = "x".repeat(40);
    process.env.ALLOW_DEMO_MODE = "true";
    process.env.APP_URL = "http://localhost:3000";
    process.env.TRUSTED_PROXY_HOPS = "1";
    delete process.env.ANTHROPIC_API_KEY;
    (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
    db = await getDb();
    await db.insert(jobs).values(publishedJob("job1", { title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 30 }, new Date()));
    await db.insert(settings).values({ id: 1, retentionDays: 30, updatedAt: new Date() } as never).onConflictDoNothing();
  });
  beforeEach(async () => {
    jar.clear();
    await db.delete(rateLimits);
  });
  afterEach(() => vi.useRealTimers());
}

export type StageRow = Partial<typeof candidates.$inferInsert> & { stageIndex: number };

/** Inserts a gated application of PLAN created ten days ago and one session per row, ids `rc<n>_<stageIndex>`. */
export async function seed(rows: StageRow[], appPatch: Partial<typeof applications.$inferInsert> = {}) {
  const n = ++seq;
  const now = Date.now();
  const appId = `ra${n}`;
  await db.insert(applications).values({ id: appId, jobId: "job1", mode: "gated", stages: PLAN, status: "active", createdAt: new Date(now - 10 * D), idempotencyKey: `key${n}`, purgeAfter: new Date(now + 20 * D), ...appPatch });
  const ids: string[] = [];
  for (const r of rows) {
    const id = `rc${n}_${r.stageIndex}`;
    ids.push(id);
    await db.insert(candidates).values({
      id, jobId: "job1", name: "Sam Lee", email: "sam.lee@example.com", applicationId: appId, stageId: PLAN[r.stageIndex]?.id, tokenHash: hashToken(generateToken()),
      tokenExpiresAt: new Date(now + 5 * D), createdAt: new Date(now - 10 * D), purgeAfter: new Date(now + 20 * D), note: "private note", ...r,
    });
  }
  return { appId, ids, n };
}

export const done = (stageIndex: number, extra: Partial<StageRow> = {}): StageRow => ({ stageIndex, status: "completed", completedAt: new Date(Date.now() - 2 * D), tokenConsumedAt: new Date(Date.now() - 3 * D), ...extra });
export const sessionsOf = (appId: string) => db.select().from(candidates).where(eq(candidates.applicationId, appId));
export const appRow = async (appId: string) => (await db.select().from(applications).where(eq(applications.id, appId)))[0]!;
