import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, expect } from "vitest";
import { createUser } from "@/app/dashboard/users/actions";
import { startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { agreementSnapshots, aiViews, candidates, jobs, ratings, reports, users } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { allCompetencies } from "@/lib/guide/schema";
import { createInvite } from "@/lib/invite";
import { resetAgreementCache } from "@/lib/review/agreement-report";
import { SECOND_RATING_SHARE, secondRatingDraw } from "@/lib/review/second-rating";
import { reviewGates } from "@/lib/review/visibility";
import type { StoredReport } from "@/lib/report/schema";
import { tempDbFile } from "../helpers/app-db";
import { fd } from "../helpers/form";
import { jar } from "../helpers/next-request";
import { saltHash } from "../helpers/password";

export const ENV_EMAIL = "boss@example.com";
const GOOD = "correct horse battery staple";
const t0 = new Date("2026-12-14T09:00:00Z");
export const NOW = new Date("2026-12-14T10:00:00Z");

export let db: Db;

const jobInput = { title: "Finance Lead", description: "Billing and reconciliation for a growing team.", seniority: "Senior", lengthMinutes: 30 };
const guide = templateGuide(jobInput);
export const compIds = allCompetencies(guide).map((c) => c.id);
const report = (ai: number): StoredReport => ({
  summary: "A summary of the interview that is long enough.",
  competencies: allCompetencies(guide).map((c) => ({ competencyId: c.id, score: ai, rationale: "Gave a concrete example.", evidence: [{ quote: "I led the migration", verified: true, turnSeq: 2 }] })),
  strengths: ["Clear examples"],
  gaps: ["Little on stakeholders"],
  band: "solid",
  weightedScore: 3.62,
  coverage: 1,
  delivery: { answers: 4, words: 200, avgWordsPerAnswer: 50, fillerPer100Words: 1, wordsPerMinute: 120 },
  heuristic: false,
});

export const userA = { id: "", email: "rater.a@example.com" };
export const userB = { id: "", email: "rater.b@example.com" };
export const viewerA = () => ({ email: userA.email, userId: userA.id });
export const viewerB = () => ({ email: userB.email, userId: userB.id });

export async function signInAs(email: string, userId: string | null) {
  jar.clear();
  expect(await startSession(email, userId)).toBe(true);
}

export const open = () => {
  reviewGates.liveAt = new Date(0);
};
export const shut = () => {
  reviewGates.liveAt = null;
};

/** Opens a fresh database with the Rate first job "jobR", the Assisted job "jobS" and two rater accounts; the review pages are live during each test. */
export function useReviewDb() {
  beforeAll(async () => {
    process.env.RECRUITER_EMAIL = ENV_EMAIL;
    process.env.RECRUITER_PASSWORD_HASH = saltHash("bootstrap-password-1");
    process.env.SESSION_SECRET = "x".repeat(40);
    process.env.DATABASE_URL = `file:${tempDbFile("p2-review-fix1")}`;
    (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
    db = await getDb();
    await db.insert(jobs).values({ id: "jobR", ...jobInput, language: "en-US", status: "published", guide, createdAt: t0, updatedAt: t0 });
    await db.insert(jobs).values({ id: "jobS", ...jobInput, language: "en-US", status: "published", guide, reviewMode: "assisted", createdAt: t0, updatedAt: t0 });
    await signInAs(ENV_EMAIL, null);
    for (const u of [userA, userB]) {
      const r = await createUser(null, fd({ email: u.email, name: "Rater Person", password: GOOD, role: "recruiter" }));
      expect(r.ok, JSON.stringify(r)).toBe(true);
      u.id = (await db.select().from(users).where(eq(users.email, u.email)))[0]!.id;
    }
  });
  beforeEach(() => {
    open();
    resetAgreementCache();
  });
  afterEach(() => shut());
}

let seq = 0;
export async function completed(jobId = "jobR", ai = 4) {
  seq += 1;
  const { candidate } = await createInvite(db, { jobId, name: `Cand ${seq}`, email: `cand${seq}@example.com`, ttlDays: 7, now: t0 });
  await db.update(candidates).set({ status: "completed", completedAt: t0 }).where(eq(candidates.id, candidate.id));
  await db.insert(reports).values({ candidateId: candidate.id, report: report(ai), source: "test-model", createdAt: t0 });
  return candidate;
}

/** A completed interview whose second-rating draw comes out the wanted way. */
export async function withDraw(drawn: boolean, jobId = "jobR") {
  let c = await completed(jobId);
  while (secondRatingDraw(c.id) < SECOND_RATING_SHARE !== drawn) c = await completed(jobId);
  return c;
}

export const month = (m: number, day = 10) => new Date(Date.UTC(2026, m - 1, day, 12));

/** A completed candidate with a first and an optional second ledger rating written straight in, dated in month m. */
export async function ledgerPair(jobId: string, m: number, first: number, second: number | null, ai: number | null = null, comp = compIds[0]!) {
  const c = await completed(jobId, ai ?? 4);
  if (ai === null) await db.delete(reports).where(eq(reports.candidateId, c.id));
  const row = (role: "first" | "second", who: string, score: number, day: number) => ({ id: `${c.id}-${role}`, candidateId: c.id, jobId, competencyId: comp, score, raterEmail: who, raterUserId: null, role, sawAiAt: null, createdAt: month(m, day) });
  await db.insert(ratings).values([row("first", "first@example.com", first, 10), ...(second === null ? [] : [row("second", "second@example.com", second, 11)])]);
  return c;
}

export const clearLedger = async () => {
  await db.delete(aiViews);
  await db.delete(ratings);
  await db.delete(agreementSnapshots);
};

export const ratingsOf = (candidateId: string) => db.select().from(ratings).where(eq(ratings.candidateId, candidateId));
