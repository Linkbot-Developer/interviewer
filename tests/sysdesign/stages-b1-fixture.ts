import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { POST as withdrawPost } from "@/app/api/interview/withdraw/route";
import { authenticate, startSession } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { applications, calendarEvents, candidates, jobs, ratings, rateLimits, settings } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, generateToken, hashToken } from "@/lib/invite";
import type { StageDef } from "@/lib/stages/types";
import { jar } from "../helpers/next-request";
import { ENV_EMAIL, ENV_PASSWORD, openRecruiterDb } from "./recruiter-db";

export { ENV_EMAIL };
export const H = 3_600_000;
export const D = 24 * H;
export const PLAN: StageDef[] = [
  { id: "a", title: "Screen", roundIds: ["x"], kind: "ai", lengthMin: 20 },
  { id: "b", title: "Deep dive", roundIds: ["y"], kind: "ai", lengthMin: 30 },
];

export let db: Db;
let seq = 0;

/** Opens a fresh database holding job1 and the settings row before the file's tests, and clears cookies, rate limits and mocks around each test. */
export function useStagesDb(prefix: string, { larkCalendar = false } = {}) {
  beforeAll(async () => {
    process.env.ALLOW_DEMO_MODE = "true";
    process.env.APP_URL = "http://localhost:3000";
    process.env.TRUSTED_PROXY_HOPS = "1";
    if (larkCalendar) process.env.CALENDAR_ORGANIZER_EMAIL = "calendar@example.com";
    delete process.env.ANTHROPIC_API_KEY;
    db = await openRecruiterDb(prefix);
    const input = { title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 30 };
    await db.insert(jobs).values({ id: "job1", ...input, language: "en-US", status: "published", guide: templateGuide(input), createdAt: new Date(), updatedAt: new Date() });
    await db.insert(settings).values({ id: 1, retentionDays: 30, updatedAt: new Date() } as never).onConflictDoNothing();
    if (larkCalendar) await db.update(settings).set({ calendarProvider: "lark" }).where(eq(settings.id, 1));
  });
  beforeEach(async () => {
    jar.clear();
    await db.delete(rateLimits);
  });
  afterEach(() => vi.restoreAllMocks());
}

export async function signIn() {
  const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
  await startSession(who!.email, who!.userId);
}

export type StageRow = Partial<typeof candidates.$inferInsert> & { stageIndex: number };
type SeedOptions = { plan?: StageDef[]; mode?: "combined" | "scheduled" | "gated"; app?: Partial<typeof applications.$inferInsert>; legacy?: boolean };

/** Returns a seeder that inserts an application on job1 (none when legacy) and one session row per StageRow, with ids starting with idPrefix. */
export const stageSeeder =
  (idPrefix: string, rowDefaults: Partial<typeof candidates.$inferInsert> = {}) =>
  async (rows: StageRow[], opts: SeedOptions = {}) => {
    const n = ++seq;
    const now = Date.now();
    const plan = opts.plan ?? PLAN;
    const appId = `${idPrefix}a${n}`;
    if (!opts.legacy) {
      await db.insert(applications).values({ id: appId, jobId: "job1", mode: opts.mode ?? "gated", stages: plan, status: "active", createdAt: new Date(now - 5 * D), idempotencyKey: `${idPrefix}key${n}`, purgeAfter: new Date(now + 20 * D), ...opts.app });
    }
    const ids: string[] = [];
    for (const r of rows) {
      const id = `${idPrefix}c${n}_${r.stageIndex}`;
      ids.push(id);
      await db.insert(candidates).values({
        id, jobId: "job1", name: "Sam Lee", email: "sam.lee@example.com", applicationId: opts.legacy ? null : appId, stageId: plan[r.stageIndex]?.id, tokenHash: hashToken(generateToken()),
        tokenExpiresAt: new Date(now + 5 * D), createdAt: new Date(now - 5 * D), purgeAfter: new Date(now + 20 * D), ...rowDefaults, ...r,
      });
    }
    return { appId, ids };
  };

export const completedStage = (stageIndex: number, extra: Partial<StageRow> = {}): StageRow => ({ stageIndex, status: "completed", completedAt: new Date(Date.now() - H), tokenConsumedAt: new Date(Date.now() - 2 * H), ...extra });
export const proceededStage = (stageIndex: number, extra: Partial<StageRow> = {}) => completedStage(stageIndex, { decision: "proceed", decisionAt: new Date(), decisionBy: "r", ...extra });

export const rate = (candidateId: string, role: "first" | "second", email: string, userId: string | null = null) =>
  db.insert(ratings).values({ id: `rt${++seq}`, candidateId, jobId: "job1", competencyId: "c1", score: 3, raterEmail: email, raterUserId: userId, role, createdAt: new Date() });

export const applicationRow = async (appId: string) => (await db.select().from(applications).where(eq(applications.id, appId)))[0]!;
export const applicationRows = (appId: string) => db.select().from(candidates).where(eq(candidates.applicationId, appId));

export const insertLarkEvent = (candidateId: string, eventId: string) =>
  db.insert(calendarEvents).values({ id: `ev${candidateId}`, candidateId, provider: "lark", eventId, calendarId: "c1", startsAt: new Date(), endsAt: new Date(), timeZone: "UTC", createdAt: new Date() });
export const consumeLink = (token: string) => consumeInvite(db, token, { state: initialState() });
export const withdrawByLink = (token: string, ip: string) =>
  withdrawPost(new Request("http://localhost/api/interview/withdraw", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ token }) }));
