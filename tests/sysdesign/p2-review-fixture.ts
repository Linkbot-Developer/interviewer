import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, expect, vi } from "vitest";
import { setReviewerScore } from "@/app/dashboard/actions";
import { createUser } from "@/app/dashboard/users/actions";
import { startSession } from "@/lib/auth";
import type { Db } from "@/lib/db";
import { aiViews, auditLog, candidates, jobs, ratings, reports, users } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { allCompetencies } from "@/lib/guide/schema";
import { createInvite } from "@/lib/invite";
import type { StoredReport } from "@/lib/report/schema";
import { SECOND_RATING_SHARE, secondRatingDraw } from "@/lib/review/second-rating";
import { reviewGates } from "@/lib/review/visibility";
import { fd } from "../helpers/form";
import { jar } from "../helpers/next-request";
import { ENV_EMAIL, openRecruiterDb } from "./recruiter-db";

export { ENV_EMAIL };
export const t0 = new Date("2026-12-14T09:00:00Z");
const jobInput = { title: "Finance Lead", description: "Billing and reconciliation for a growing team.", seniority: "Senior", lengthMinutes: 30 };
const guide = templateGuide(jobInput);
const comps = allCompetencies(guide);
export const compIds = comps.map((c) => c.id);

export const report = (): StoredReport => ({
  summary: "A summary of the interview that is long enough.",
  competencies: comps.map((c, i) => ({ competencyId: c.id, score: 4 - (i % 2), rationale: "Gave a concrete example.", evidence: [{ quote: "I led the migration", verified: true, turnSeq: 2 }] })),
  strengths: ["Clear examples"],
  gaps: ["Little on stakeholders"],
  band: "solid",
  weightedScore: 3.62,
  coverage: 1,
  delivery: { answers: 4, words: 200, avgWordsPerAnswer: 50, fillerPer100Words: 1, wordsPerMinute: 120 },
  heuristic: false,
});

export let db: Db;
export const userA = { id: "", email: "rater.a@example.com" };
export const userB = { id: "", email: "rater.b@example.com" };
export const viewerA = () => ({ email: userA.email, userId: userA.id });
export const viewerB = () => ({ email: userB.email, userId: userB.id });

export const insertJob = (id: string, extra: Partial<typeof jobs.$inferInsert> = {}) =>
  db.insert(jobs).values({ id, ...jobInput, language: "en-US", status: "published", guide, createdAt: t0, updatedAt: t0, ...extra });
export const jobRow = async (id: string) => (await db.select().from(jobs).where(eq(jobs.id, id)))[0]!;
export const ratingsOf = (candidateId: string) => db.select().from(ratings).where(eq(ratings.candidateId, candidateId));
export const aiViewsOf = (candidateId: string) => db.select().from(aiViews).where(eq(aiViews.candidateId, candidateId));
export const auditOf = async (candidateId: string, action: string) => (await db.select().from(auditLog).where(eq(auditLog.candidateId, candidateId))).filter((a) => a.action === action);

export async function signInAs(email: string, userId: string | null) {
  jar.clear();
  expect(await startSession(email, userId)).toBe(true);
}

/** Opens the review gates and a fresh database with job1 (Rate first), jobA (Assisted) and the two raters' accounts. */
export function useReviewDb(prefix: string) {
  beforeAll(async () => {
    reviewGates.liveAt = new Date(0);
    db = await openRecruiterDb(prefix);
    await insertJob("job1");
    await insertJob("jobA", { reviewMode: "assisted" });
    await signInAs(ENV_EMAIL, null);
    for (const u of [userA, userB]) {
      const r = await createUser(null, fd({ email: u.email, name: "Rater Person", password: "correct horse battery staple", role: "recruiter" }));
      expect(r.ok, JSON.stringify(r)).toBe(true);
      u.id = (await db.select().from(users).where(eq(users.email, u.email)))[0]!.id;
    }
  });
  beforeEach(() => {
    vi.stubEnv("SESSION_SECRET", "x".repeat(40));
  });
}

let seq = 0;
/** A completed candidate on the given job, with a stored AI scorecard. */
export async function completedCandidate(jobId = "job1") {
  seq += 1;
  const { candidate } = await createInvite(db, { jobId, name: `Cand ${seq}`, email: `cand${seq}@example.com`, ttlDays: 7, now: t0 });
  await db.update(candidates).set({ status: "completed", completedAt: t0 }).where(eq(candidates.id, candidate.id));
  await db.insert(reports).values({ candidateId: candidate.id, report: report(), source: "test-model", createdAt: t0 });
  return candidate;
}

export async function undrawnCandidate() {
  let c = await completedCandidate();
  while (secondRatingDraw(c.id) < SECOND_RATING_SHARE) c = await completedCandidate();
  return c;
}

export async function drawnCandidate() {
  for (let i = 0; i < 200; i++) {
    const c = await completedCandidate();
    if (secondRatingDraw(c.id) < SECOND_RATING_SHARE) return c;
  }
  throw new Error("no drawn candidate in 200 tries");
}

export const rateAll = async (candidateId: string, score = "3") => {
  for (const id of compIds) await setReviewerScore(candidateId, id, fd({ score }));
};
