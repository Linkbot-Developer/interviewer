import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ map: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.map.has(name) ? { name, value: jar.map.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.map.set(name, value),
    delete: (name: string) => void jar.map.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { setReviewerScore, trySetReviewerScore } from "@/app/dashboard/actions";
import { saveSecondRating, setReviewMode, trySaveSecondRating } from "@/app/dashboard/review/actions";
import { createUser } from "@/app/dashboard/users/actions";
import { startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { agreementSnapshots, aiViews, candidates, jobs, ratings, reports, users } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { allCompetencies } from "@/lib/guide/schema";
import { createInvite } from "@/lib/invite";
import { comparison } from "@/lib/comparison";
import { deleteCandidateData } from "@/lib/retention";
import { GET as agreementRoute } from "@/app/api/review/agreement/route";
import { GET as candidateExport } from "@/app/api/candidates/[id]/export/route";
import { REPORT_CACHE_MS, buildAgreementReport, cachedAgreementReport, collectPairs, resetAgreementCache, writeSnapshots } from "@/lib/review/agreement-report";
import { MIN_PAIRS, addMoments, computeAgreement, iccFromMoments, iccInterval, interviewsNeeded, momentsOf, planPeriods, type PairRow } from "@/lib/review/agreement";
import { DRAWN_FOR_SECOND_RATING, recordAiView, saveRating } from "@/lib/review/ledger";
import { SECOND_RATING_SHARE, secondRatingDraw } from "@/lib/review/second-rating";
import { ASSISTED_MODE_ALLOWED, ASSISTED_UNAVAILABLE, REVIEW_PAGES_LIVE_AT, aiVisible, assessmentView, reviewGates } from "@/lib/review/visibility";
import { getReviewView } from "@/lib/review/view";
import type { StoredReport } from "@/lib/report/schema";

const ENV_EMAIL = "boss@example.com";
const GOOD = "correct horse battery staple";
const t0 = new Date("2026-12-14T09:00:00Z");
const NOW = new Date("2026-12-14T10:00:00Z");
let db: Db;

const saltHash = (pw: string) => {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(pw, salt, 64).toString("hex")}`;
};
const fd = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const jobInput = { title: "Finance Lead", description: "Billing and reconciliation for a growing team.", seniority: "Senior", lengthMinutes: 30 };
const guide = templateGuide(jobInput);
const compIds = allCompetencies(guide).map((c) => c.id);
const report = (ai = 4): StoredReport => ({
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

let seq = 0;
async function completed(jobId = "jobR", ai = 4) {
  seq += 1;
  const { candidate } = await createInvite(db, { jobId, name: `Cand ${seq}`, email: `cand${seq}@example.com`, ttlDays: 7, now: t0 });
  await db.update(candidates).set({ status: "completed", completedAt: t0 }).where(eq(candidates.id, candidate.id));
  await db.insert(reports).values({ candidateId: candidate.id, report: report(ai), source: "test-model", createdAt: t0 });
  return candidate;
}
/** A completed interview whose second-rating draw comes out the wanted way. */
async function withDraw(drawn: boolean, jobId = "jobR") {
  let c = await completed(jobId);
  while (secondRatingDraw(c.id) < SECOND_RATING_SHARE !== drawn) c = await completed(jobId);
  return c;
}
const userA = { id: "", email: "rater.a@example.com" };
const userB = { id: "", email: "rater.b@example.com" };
const viewerA = () => ({ email: userA.email, userId: userA.id });
const viewerB = () => ({ email: userB.email, userId: userB.id });
async function signInAs(email: string, userId: string | null) {
  jar.map.clear();
  expect(await startSession(email, userId)).toBe(true);
}
const month = (m: number, day = 10) => new Date(Date.UTC(2026, m - 1, day, 12));
const open = () => {
  reviewGates.liveAt = new Date(0);
  reviewGates.assistedAllowed = true;
};
const shut = () => {
  reviewGates.liveAt = null;
  reviewGates.assistedAllowed = false;
};

beforeAll(async () => {
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = saltHash("bootstrap-password-1");
  process.env.SESSION_SECRET = "x".repeat(40);
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-p2-review-fix1-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
  await db.insert(jobs).values({ id: "jobR", ...jobInput, language: "en-US", status: "published", guide, createdAt: t0, updatedAt: t0 });
  await db.insert(jobs).values({ id: "jobS", ...jobInput, language: "en-US", status: "published", guide, reviewMode: "assisted", createdAt: t0, updatedAt: t0 });
  await signInAs(ENV_EMAIL, null);
  for (const u of [userA, userB]) {
    const r = await createUser(null, fd({ email: u.email, name: "Rater Person", password: GOOD, role: "recruiter" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
  }
  userA.id = (await db.select().from(users).where(eq(users.email, userA.email)))[0]!.id;
  userB.id = (await db.select().from(users).where(eq(users.email, userB.email)))[0]!.id;
});
beforeEach(() => {
  open();
  resetAgreementCache();
});
afterEach(() => shut());

/** A candidate with ledger rows written straight in, for the agreement tests. */
async function ledgerPair(jobId: string, m: number, first: number, second: number | null, ai: number | null = null, comp = compIds[0]!) {
  const c = await completed(jobId, ai ?? 4);
  if (ai === null) await db.delete(reports).where(eq(reports.candidateId, c.id));
  const row = (role: "first" | "second", who: string, score: number, day: number) => ({ id: `${c.id}-${role}`, candidateId: c.id, jobId, competencyId: comp, score, raterEmail: who, raterUserId: null, role, sawAiAt: null, createdAt: month(m, day) });
  await db.insert(ratings).values([row("first", "first@example.com", first, 10), ...(second === null ? [] : [row("second", "second@example.com", second, 11)])]);
  return c;
}
const clearLedger = async () => {
  await db.delete(aiViews);
  await db.delete(ratings);
  await db.delete(agreementSnapshots);
};

describe("item 1: nothing counts until the review pages are live", () => {
  it("ships with the review pages live (set 2026-12-14, after uiux f2/f3) and Assisted still not allowed", () => {
    expect(REVIEW_PAGES_LIVE_AT).toBeInstanceOf(Date);
    expect(ASSISTED_MODE_ALLOWED).toBe(false);
  });

  it("while unset, collectPairs returns no pairs, writeSnapshots writes nothing, and the CSV says why", async () => {
    await clearLedger();
    for (let i = 0; i < 6; i++) await ledgerPair("jobR", 9, 1 + (i % 5), 2 + (i % 4));
    shut();
    const got = await collectPairs(db);
    expect(got.rows).toHaveLength(0);
    expect(got.gated).toBe(true);
    expect(await writeSnapshots(db, NOW)).toBe(0);
    expect(await db.select().from(agreementSnapshots)).toHaveLength(0);
    await signInAs(ENV_EMAIL, null);
    const text = await (await agreementRoute()).text();
    expect(text).toMatch(/review pages do not yet record/i);
  });

  it("once set, ratings created before it are excluded and counted", async () => {
    await clearLedger();
    for (let i = 0; i < 3; i++) await ledgerPair("jobR", 9, 3, 3); // before
    for (let i = 0; i < 4; i++) await ledgerPair("jobR", 11, 3, 4); // after
    reviewGates.liveAt = new Date(Date.UTC(2026, 9, 1)); // 1 Oct
    const got = await collectPairs(db);
    expect(got.gated).toBe(false);
    expect(got.rows.filter((r) => r.second !== null)).toHaveLength(4);
    expect(got.excludedBeforeLive).toBeGreaterThanOrEqual(6);
  });
});

describe("items 1 and 8: Assisted mode is gated by the build", () => {
  it("setReviewMode(assisted) is refused while the live-at time is unset, with the stated message", async () => {
    await signInAs(ENV_EMAIL, null);
    reviewGates.liveAt = null;
    reviewGates.assistedAllowed = true;
    const r = await setReviewMode("jobR", "assisted");
    expect(r).toEqual({ ok: false, error: "Assisted mode becomes available when the review pages record when AI numbers are shown." });
    expect(ASSISTED_UNAVAILABLE).toBe(r.error);
    expect((await db.select().from(jobs).where(eq(jobs.id, "jobR")))[0]!.reviewMode).toBe("rate_first");
  });

  it("is refused unless ASSISTED_MODE_ALLOWED is true, even when the pages are live", async () => {
    await signInAs(ENV_EMAIL, null);
    reviewGates.liveAt = new Date(0);
    reviewGates.assistedAllowed = false;
    expect((await setReviewMode("jobR", "assisted")).ok).toBe(false);
    reviewGates.assistedAllowed = true;
    expect((await setReviewMode("jobR", "assisted")).ok).toBe(true);
    expect((await setReviewMode("jobR", "rate_first")).ok).toBe(true); // going back is never refused
    reviewGates.liveAt = null;
    reviewGates.assistedAllowed = false;
    expect((await setReviewMode("jobR", "rate_first")).ok).toBe(true);
  });

  it("a job already set to assisted shows nothing while the gate is shut: view, loader, compare and export", async () => {
    const c = await completed("jobS");
    shut();
    expect(aiVisible({ reviewMode: "assisted" })).toBe(false);
    const view = await getReviewView(db, c.id, viewerA());
    expect(view!.aiVisible).toBe(false);
    expect(view!.band).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain("Gave a concrete example");
    const [job] = await db.select().from(jobs).where(eq(jobs.id, "jobS"));
    const cmp = await comparison(db, job!, viewerA());
    expect(cmp.rows.every((r) => r.report === null && r.cells.every((x) => x.ai === null))).toBe(true);
    expect(assessmentView(job!, c, report(), [], viewerA()).band).toBeUndefined();
    open();
    expect(aiVisible({ reviewMode: "assisted" })).toBe(true);
  });
});

describe("item 2: the blind second rating and the shared mirror", () => {
  it("a drawn interview never gets the candidates.reviewerScores mirror", async () => {
    const c = await withDraw(true);
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    const [row] = await db.select().from(candidates).where(eq(candidates.id, c.id));
    expect(row!.secondRating).toBe("requested");
    expect(row!.reviewerScores).toBeNull();
    expect(await db.select().from(ratings).where(eq(ratings.candidateId, c.id))).toHaveLength(1);
  });

  it("an interview that is not drawn still gets the mirror from its single first rater", async () => {
    const c = await withDraw(false);
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    expect((await db.select().from(candidates).where(eq(candidates.id, c.id)))[0]!.reviewerScores).toEqual({ [compIds[0]!]: 4 });
  });

  it("never merges raters: a second first-rater does not write into, or read from, the mirror", async () => {
    const c = await withDraw(false);
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    await signInAs(userB.email, userB.id);
    await setReviewerScore(c.id, compIds[1]!, fd({ score: "2" }));
    expect((await db.select().from(candidates).where(eq(candidates.id, c.id)))[0]!.reviewerScores).toEqual({ [compIds[0]!]: 4 });
    expect(await db.select().from(ratings).where(eq(ratings.candidateId, c.id))).toHaveLength(2); // B's rating is still in the ledger
  });

  it("setReviewerScore refuses a person who is not the first rater of a drawn interview, with the message, and writes nothing", async () => {
    const c = await withDraw(true);
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    await signInAs(userB.email, userB.id);
    const refused = await trySetReviewerScore(c.id, compIds[0]!, fd({ score: "2" }));
    expect(refused).toEqual({ ok: false, error: "This interview is drawn for a blind second rating. Rate it from the second-rating queue." });
    expect(DRAWN_FOR_SECOND_RATING).toBe(refused.error);
    // The form action itself returns nothing (a form action must), and writes nothing either.
    expect(await setReviewerScore(c.id, compIds[0]!, fd({ score: "2" }))).toBeUndefined();
    const rows = await db.select().from(ratings).where(eq(ratings.candidateId, c.id));
    expect(rows.map((r) => r.raterEmail)).toEqual([userA.email]);
    // B can still do the second rating, and A may carry on as first rater.
    await saveSecondRating(c.id, compIds[0]!, fd({ score: "3" }));
    expect((await db.select().from(ratings).where(eq(ratings.candidateId, c.id))).some((r) => r.role === "second" && r.raterEmail === userB.email)).toBe(true);
    await signInAs(userA.email, userA.id);
    expect(await trySetReviewerScore(c.id, compIds[1]!, fd({ score: "5" }))).toEqual({ ok: true });
  });

  it("trySaveSecondRating says why a score was not saved, and saveSecondRating still returns nothing", async () => {
    const c = await withDraw(true);
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    // The first rater may not give the second rating.
    expect(await trySaveSecondRating(c.id, compIds[0]!, fd({ score: "3" }))).toEqual({ ok: false, error: "You rated this interview first, so someone else has to give the second rating." });
    await signInAs(userB.email, userB.id);
    expect(await trySaveSecondRating(c.id, compIds[0]!, fd({ score: "9" }))).toEqual({ ok: false, error: "Choose a score from 1 to 5, or no evidence." });
    expect(await trySaveSecondRating(c.id, "no-such-competency", fd({ score: "3" }))).toEqual({ ok: false, error: "That competency is not part of this interview." });
    expect(await trySaveSecondRating(c.id, compIds[0]!, fd({ score: "3" }))).toEqual({ ok: true });
    expect(await saveSecondRating(c.id, compIds[1]!, fd({ score: "2" }))).toBeUndefined();
    const undrawn = await withDraw(false);
    expect(await trySaveSecondRating(undrawn.id, compIds[0]!, fd({ score: "3" }))).toEqual({ ok: false, error: "This interview is not waiting for a second rating." });
  });

  it("a blind second rater gets no decision, note, other ratings or activity from the export or the comparison (re-check M1)", async () => {
    const c = await withDraw(true);
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    await db.update(candidates).set({ decision: "shortlist", decisionBy: userA.email, decisionAt: new Date(), note: "first rater's private note" }).where(eq(candidates.id, c.id));
    const [job] = await db.select().from(jobs).where(eq(jobs.id, "jobR"));
    const exportAs = async () => JSON.parse(await (await candidateExport(new Request("http://localhost/x"), { params: Promise.resolve({ id: c.id }) })).text());
    // The first rater still sees everything.
    const first = await exportAs();
    expect(first.humanReview.decision).toBe("shortlist");
    expect(first.humanReview.note).toBe("first rater's private note");
    expect((await comparison(db, job!, { email: userA.email, userId: userA.id })).rows.find((r) => r.candidate.id === c.id)!.candidate.note).toBe("first rater's private note");
    // The second rater sees none of it.
    await signInAs(userB.email, userB.id);
    const blind = await exportAs();
    expect(blind.humanReview.decision).toBeNull();
    expect(blind.humanReview.decidedBy).toBeNull();
    expect(blind.humanReview.note).toBeNull();
    expect(blind.humanReview.allRatings).toBeUndefined();
    expect(blind.activity).toEqual([]);
    expect(blind.aiAssessment === null || blind.aiAssessment.withheld !== undefined).toBe(true);
    const row = (await comparison(db, job!, viewerB())).rows.find((r) => r.candidate.id === c.id)!;
    expect([row.candidate.decision, row.candidate.decisionBy, row.candidate.decisionAt, row.candidate.note]).toEqual([null, null, null, null]);
    expect(JSON.stringify(blind)).not.toContain("first rater's private note");
  });

  it("comparison rows are narrowed: the candidate carries no reviewerScores", async () => {
    const c = await withDraw(false);
    await db.update(candidates).set({ reviewerScores: { [compIds[0]!]: 5 } }).where(eq(candidates.id, c.id));
    const [job] = await db.select().from(jobs).where(eq(jobs.id, "jobR"));
    const { rows } = await comparison(db, job!, viewerB());
    const row = rows.find((r) => r.candidate.id === c.id)!;
    expect("reviewerScores" in row.candidate).toBe(false);
    expect(JSON.stringify(row)).not.toContain('"reviewerScores"');
  });
});

describe("item 9: a second rater gets no quotes", () => {
  it("getReviewView withholds the quotes from the person who can second-rate, not from the first rater", async () => {
    const c = await withDraw(true);
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    const first = await getReviewView(db, c.id, viewerA());
    expect(first!.quotesWithheld).toBe(false);
    expect(first!.competencies.every((x) => x.quotes.length > 0)).toBe(true);
    const second = await getReviewView(db, c.id, viewerB());
    expect(second!.canSecondRate).toBe(true);
    expect(second!.quotesWithheld).toBe(true);
    expect(second!.competencies.every((x) => x.quotes.length === 0)).toBe(true);
    expect(JSON.stringify(second)).not.toContain("I led the migration");
    // Once the second rating is done the interview is no longer blind.
    await signInAs(userB.email, userB.id);
    for (const id of compIds) await saveSecondRating(c.id, id, fd({ score: "3" }));
    const after = await getReviewView(db, c.id, viewerB());
    expect(after!.secondRating).toBe("done");
    expect(after!.quotesWithheld).toBe(false);
  });
});

describe("item 6: nothing is written for an erased candidate", () => {
  it("a rating and an AI-view mark written from a stale read after erasure leave no rows", async () => {
    const c = await withDraw(true);
    const [stale] = await db.select().from(candidates).where(eq(candidates.id, c.id)); // the check passed here
    await deleteCandidateData(db, c.id, "recruiter", "deleted by recruiter", false); // the delete lands before the write
    await saveRating(db, { candidate: stale!, competencyId: compIds[0]!, score: 3, rater: viewerA(), role: "first" });
    await recordAiView(db, c.id, viewerA());
    expect(await db.select().from(ratings).where(eq(ratings.candidateId, c.id))).toHaveLength(0);
    expect(await db.select().from(aiViews).where(eq(aiViews.candidateId, c.id))).toHaveLength(0);
    const [row] = await db.select().from(candidates).where(eq(candidates.id, c.id));
    expect(row!.secondRatingDraw).toBeNull(); // the draw update did not run either
  });
});

describe("item 4 and 5: the agreement endpoint", () => {
  it("GET does not write snapshots", async () => {
    await clearLedger();
    for (let i = 0; i < 6; i++) await ledgerPair("jobR", 9, 1 + (i % 5), 2 + (i % 4));
    await signInAs(ENV_EMAIL, null);
    expect((await agreementRoute()).status).toBe(200);
    expect(await db.select().from(agreementSnapshots)).toHaveLength(0);
    await writeSnapshots(db, NOW);
    expect((await db.select().from(agreementSnapshots)).length).toBeGreaterThan(0);
  });

  it("percent_identical and percent_within_one are null below the minimum pairs", () => {
    const rows = (n: number): PairRow[] => Array.from({ length: n }, (_, i) => ({ candidate: `c${i}`, competencyId: "k", first: 3, second: 3, ai: null }));
    const few = computeAgreement(rows(MIN_PAIRS - 1)).groups.find((g) => g.competencyId === "k")!;
    expect(few.pctIdentical).toBeNull();
    expect(few.pctWithinOne).toBeNull();
    const enough = computeAgreement(rows(MIN_PAIRS)).groups.find((g) => g.competencyId === "k")!;
    expect(enough.pctIdentical).toBe(1);
  });

  it("the report is cached for five minutes per process, then rebuilt", async () => {
    await clearLedger();
    const a = await cachedAgreementReport(db, NOW);
    await ledgerPair("jobR", 9, 3, 3);
    const same = await cachedAgreementReport(db, new Date(NOW.getTime() + 60_000));
    expect(same).toBe(a);
    const later = await cachedAgreementReport(db, new Date(NOW.getTime() + REPORT_CACHE_MS + 1));
    expect(later).not.toBe(a);
    expect(REPORT_CACHE_MS).toBe(5 * 60 * 1000);
  });

  it("the AI-minus-first figure comes only from Assisted jobs, so one more Rate first interview cannot reveal an AI score", async () => {
    await clearLedger();
    await ledgerPair("jobR", 9, 3, 3, 5);
    await ledgerPair("jobS", 9, 3, 3, 5);
    const { rows } = await collectPairs(db);
    const byJob = await db.select({ id: candidates.id, job: candidates.jobId }).from(candidates);
    const jobOf = new Map(byJob.map((x) => [x.id, x.job]));
    expect(rows.filter((r) => jobOf.get(r.candidate) === "jobR").every((r) => r.ai === null)).toBe(true);
    expect(rows.filter((r) => jobOf.get(r.candidate) === "jobS").every((r) => r.ai === 5)).toBe(true);
  });
});

describe("item 3: pooled report, carry rows, expected volume", () => {
  const pairsFor = (n: number, shift: number): [number, number][] => Array.from({ length: n }, (_, i) => [1 + ((i + shift) % 5), 1 + ((i * 2 + shift) % 5)] as [number, number]);

  it("pools stored periods with months not yet stored, from the moment sums, and lists the periods", async () => {
    await clearLedger();
    const stored = pairsFor(40, 0);
    const m = momentsOf(stored);
    for (const comp of ["*", compIds[0]!]) {
      await db.insert(agreementSnapshots).values({ id: `s-${comp}`, periodStart: "2026-08", periodEnd: "2026-08", competencyId: comp, statistic: "icc_2_1", nPairs: m.n, raters: 2, sa: m.sa, sb: m.sb, saa: m.saa, sbb: m.sbb, sab: m.sab, estimate: null, ciLow: null, ciHigh: null, retentionDays: 30, createdAt: month(9, 1) });
    }
    const live = pairsFor(12, 3);
    for (const [a, b] of live) await ledgerPair("jobR", 10, a, b);
    // A live month that a stored period already covers is not counted twice.
    for (const [a, b] of pairsFor(3, 1)) await ledgerPair("jobR", 8, a, b);
    const report = await buildAgreementReport(db, NOW);
    const g = report.groups.find((x) => x.competencyId === compIds[0])!;
    if (g.icc.status !== "ok") throw new Error(JSON.stringify(g.icc));
    expect(g.icc.n).toBe(52);
    expect(g.icc.estimate).toBeCloseTo(iccFromMoments(addMoments(m, momentsOf(live)))!, 9);
    expect(g.icc.low).toBeLessThan(g.icc.estimate);
    expect(g.icc.high).toBeGreaterThan(g.icc.estimate);
    const periods = report.periods.filter((p) => p.competencyId === compIds[0] && p.statistic === "icc_2_1");
    expect(periods.map((p) => [p.start, p.end, p.n, p.stored])).toEqual([["2026-08", "2026-08", 40, true], ["2026-10", "2026-10", 12, false]]);
    expect(periods.every((p) => p.n >= 5)).toBe(true);
    await signInAs(ENV_EMAIL, null);
    resetAgreementCache();
    const text = await (await agreementRoute()).text();
    expect(text).toMatch(/Periods pooled/);
    expect(text).toMatch(/2026-08,2026-08,40/);
  });

  it("a closed month under 5 pairs is carried, not dropped, and written once the total reaches 5, even after erasure", async () => {
    await clearLedger();
    const ids: string[] = [];
    for (const [a, b] of pairsFor(3, 0)) ids.push((await ledgerPair("jobR", 9, a, b)).id);
    expect(await writeSnapshots(db, NOW)).toBe(0); // nothing reaches 5 yet
    const carry = (await db.select().from(agreementSnapshots)).filter((x) => x.statistic.endsWith(":carry"));
    expect(carry.length).toBeGreaterThan(0);
    expect(carry.every((x) => x.nPairs === 3)).toBe(true);
    expect(JSON.stringify(carry)).not.toContain("cand");
    // The September interviews are erased before October closes.
    for (const id of ids) await deleteCandidateData(db, id, "system", "retention period elapsed", false);
    expect(await db.select().from(ratings)).toHaveLength(0);
    for (const [a, b] of pairsFor(3, 2)) await ledgerPair("jobR", 10, a, b);
    expect(await writeSnapshots(db, NOW)).toBeGreaterThan(0);
    const rows = await db.select().from(agreementSnapshots);
    const icc = rows.filter((x) => x.competencyId === compIds[0] && x.statistic === "icc_2_1");
    expect(icc.map((x) => [x.periodStart, x.periodEnd, x.nPairs])).toEqual([["2026-09", "2026-10", 6]]);
    expect(rows.filter((x) => x.statistic.endsWith(":carry") && x.competencyId === compIds[0])).toHaveLength(0); // consumed
    // Idempotent.
    expect(await writeSnapshots(db, NOW)).toBe(0);
    // The report and CSV never list a carry row or a period under 5.
    resetAgreementCache();
    const rep = await buildAgreementReport(db, NOW);
    expect(rep.periods.every((p) => p.n >= 5 && !p.statistic.includes("carry"))).toBe(true);
  });

  it("planPeriods carries a small tail forward instead of dropping or folding it", () => {
    const m = (n: number) => momentsOf(pairsFor(n, 0));
    const out = planPeriods([{ month: "2026-09", m: m(2) }, { month: "2026-10", m: m(4) }, { month: "2026-11", m: m(7) }, { month: "2026-12", m: m(3) }]);
    expect(out.periods.map((p) => [p.start, p.end, p.m.n])).toEqual([["2026-09", "2026-10", 6], ["2026-11", "2026-11", 7]]);
    expect(out.carry && [out.carry.start, out.carry.end, out.carry.m.n]).toEqual(["2026-12", "2026-12", 3]);
    expect(planPeriods([{ month: "2026-09", m: m(5) }]).carry).toBeNull();
  });

  it("states how many interviews a retention window must hold before numbers appear, from the constants", async () => {
    expect(interviewsNeeded(30, 0.2)).toBe(150);
    expect(interviewsNeeded(30, 0.25)).toBe(120);
    await clearLedger();
    const rep = await buildAgreementReport(db, NOW);
    expect(rep.interviewsNeeded).toBe(Math.ceil(MIN_PAIRS / SECOND_RATING_SHARE));
    expect(rep.note).toMatch(/150 interviews/);
    expect(rep.note).toMatch(/30 days/);
  });

  it("the analytic interval matches the published Shrout and Fleiss example (ICC(2,1) about 0.29, 0.02 to 0.76)", () => {
    // n = 6 targets, k = 4 raters; mean squares from the Shrout and Fleiss (1979) data.
    const data = [[9, 2, 5, 8], [6, 1, 3, 2], [8, 4, 6, 8], [7, 1, 2, 6], [10, 5, 6, 9], [6, 2, 4, 7]];
    const n = 6, k = 4;
    const all = data.flat();
    const gm = all.reduce((s, x) => s + x, 0) / all.length;
    const rowM = data.map((r) => r.reduce((s, x) => s + x, 0) / k);
    const colM = [0, 1, 2, 3].map((j) => data.reduce((s, r) => s + r[j]!, 0) / n);
    const sst = all.reduce((s, x) => s + (x - gm) ** 2, 0);
    const ssr = k * rowM.reduce((s, x) => s + (x - gm) ** 2, 0);
    const ssc = n * colM.reduce((s, x) => s + (x - gm) ** 2, 0);
    const out = iccInterval({ n, k, msr: ssr / (n - 1), msc: ssc / (k - 1), mse: (sst - ssr - ssc) / ((n - 1) * (k - 1)) });
    expect(out!.estimate).toBeCloseTo(0.29, 2);
    expect(out!.low).toBeCloseTo(0.02, 1);
    expect(out!.high).toBeCloseTo(0.76, 1);
  });
});

describe("item 10: the candidate export after a decision", () => {
  const ask = async (id: string) => {
    const res = await candidateExport(new Request("http://x"), { params: Promise.resolve({ id }) });
    return JSON.parse(await res.text());
  };

  it("before a decision: no AI scores in Rate first, and only the exporting person's ratings", async () => {
    const c = await withDraw(false);
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    await signInAs(userB.email, userB.id);
    await setReviewerScore(c.id, compIds[1]!, fd({ score: "2" }));
    await signInAs(ENV_EMAIL, null);
    const packet = await ask(c.id);
    expect(packet.aiAssessment.withheld).toBeTruthy();
    expect(packet.aiAssessment.band).toBeUndefined();
    expect(packet.humanReview.allRatings).toBeUndefined();
    // Nobody's ratings in the human-review block (the audit activity list has always named who acted, never what score).
    expect(JSON.stringify(packet.humanReview)).not.toContain(userA.email);
    expect(JSON.stringify(packet.humanReview)).not.toContain(userB.email);
    expect(packet.humanReview.reviewerScores).toEqual({}); // the exporting administrator has rated nothing
  });

  it("once a decision is recorded: the AI assessment and every rater's ledger ratings are included", async () => {
    const c = await withDraw(false);
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    await signInAs(userB.email, userB.id);
    await setReviewerScore(c.id, compIds[1]!, fd({ score: "2" }));
    await db.update(candidates).set({ decision: "shortlist", decisionBy: ENV_EMAIL, decisionAt: NOW }).where(eq(candidates.id, c.id));
    await signInAs(ENV_EMAIL, null);
    const packet = await ask(c.id);
    expect(packet.aiAssessment.band).toBe("solid");
    expect(packet.aiAssessment.weightedScore).toBe(3.62);
    expect(packet.aiAssessment.summary).toMatch(/summary/);
    expect(packet.aiAssessment.withheld).toBeUndefined();
    const all = packet.humanReview.allRatings as { raterEmail: string; role: string; competencyId: string; score: number | null; at: string }[];
    expect(all.map((r) => [r.raterEmail, r.role, r.competencyId, r.score]).sort()).toEqual(
      [[userA.email, "first", compIds[0], 4], [userB.email, "first", compIds[1], 2]].sort(),
    );
    expect(all.every((r) => typeof r.at === "string")).toBe(true);
  });
});
