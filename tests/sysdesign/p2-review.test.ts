import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The Next request scope, replaced by a cookie jar and a redirect that throws.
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

import { setReviewerScore } from "@/app/dashboard/actions";
import { saveSecondRating, setReviewMode } from "@/app/dashboard/review/actions";
import { createUser } from "@/app/dashboard/users/actions";
import { startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { agreementSnapshots, aiViews, auditLog, candidates, jobs, ratings, rateLimits, reports } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { createInvite } from "@/lib/invite";
import { allCompetencies } from "@/lib/guide/schema";
import { comparison } from "@/lib/comparison";
import { deleteCandidateData } from "@/lib/retention";
import { RELATED_TABLES } from "@/lib/retention-columns";
import { GET as agreementRoute } from "@/app/api/review/agreement/route";
import { buildAgreementReport, collectPairs, writeSnapshots } from "@/lib/review/agreement-report";
import { secondRatingQueue } from "@/lib/review/queue";
import { maybeRunMaintenance } from "@/lib/maintenance-trigger";
import { runMaintenance } from "@/lib/maintenance";
import { GET as candidateExport } from "@/app/api/candidates/[id]/export/route";
import { GET as jobExport } from "@/app/api/jobs/[id]/export/route";
import { BAND_LABELS } from "@/lib/report/schema";
import { SECOND_RATING_SHARE, secondRatingDraw } from "@/lib/review/second-rating";
import { assessmentView, reviewGates } from "@/lib/review/visibility";
import { getReviewView } from "@/lib/review/view";
import type { StoredReport } from "@/lib/report/schema";

const ENV_EMAIL = "boss@example.com";
const GOOD = "correct horse battery staple";
const t0 = new Date("2026-12-14T09:00:00Z");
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
const comps = allCompetencies(guide);
const compIds = comps.map((c) => c.id);

const report = (): StoredReport => ({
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

let seq = 0;
/** A completed candidate with a stored scorecard, on the given job. */
async function completed(jobId = "job1") {
  seq += 1;
  const { candidate } = await createInvite(db, { jobId, name: `Cand ${seq}`, email: `cand${seq}@example.com`, ttlDays: 7, now: t0 });
  await db.update(candidates).set({ status: "completed", completedAt: t0 }).where(eq(candidates.id, candidate.id));
  await db.insert(reports).values({ candidateId: candidate.id, report: report(), source: "test-model", createdAt: t0 });
  return candidate;
}

/** Signs in as the given account for the next actions. */
async function signInAs(email: string, userId: string | null) {
  jar.map.clear();
  expect(await startSession(email, userId)).toBe(true);
}
let userA = { id: "", email: "rater.a@example.com" };
let userB = { id: "", email: "rater.b@example.com" };
const viewerA = () => ({ email: userA.email, userId: userA.id });
const viewerB = () => ({ email: userB.email, userId: userB.id });
const rateAll = async (candidateId: string, score = "3") => {
  for (const id of compIds) await setReviewerScore(candidateId, id, fd({ score }));
};

beforeAll(async () => {
  // This file tests the behaviour with the review gates open; p2-review-fix1.test.ts covers them shut.
  reviewGates.liveAt = new Date(0);
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  process.env.RECRUITER_PASSWORD_HASH = saltHash("bootstrap-password-1");
  process.env.SESSION_SECRET = "x".repeat(40);
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-p2-review-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
  await db.insert(jobs).values({ id: "job1", ...jobInput, language: "en-US", status: "published", guide, createdAt: t0, updatedAt: t0 });
  await db.insert(jobs).values({ id: "jobA", ...jobInput, language: "en-US", status: "published", guide, reviewMode: "assisted", createdAt: t0, updatedAt: t0 });
  // Two staff accounts through the real user action, signed in as the bootstrap administrator.
  await signInAs(ENV_EMAIL, null);
  for (const u of [userA, userB]) {
    const r = await createUser(null, fd({ email: u.email, name: "Rater Person", password: GOOD, role: "recruiter" }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
  }
  const { users } = await import("@/lib/db/schema");
  userA.id = (await db.select().from(users).where(eq(users.email, userA.email)))[0]!.id;
  userB.id = (await db.select().from(users).where(eq(users.email, userB.email)))[0]!.id;
});

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "x".repeat(40));
});

describe("assessmentView: Rate first opens the AI's assessment once the viewer has scored every competency", () => {
  const hidden = (v: NonNullable<Awaited<ReturnType<typeof getReviewView>>>) => {
    expect(v.aiVisible).toBe(false);
    expect(v).not.toHaveProperty("overall");
    expect(v.competencies).toHaveLength(compIds.length);
    for (const comp of v.competencies) {
      expect(comp).not.toHaveProperty("ai");
      expect(comp.quotes[0]?.quote).toBe("I led the migration");
    }
    expect(JSON.stringify(v)).not.toContain("3.62");
    expect(JSON.stringify(v)).not.toContain("Gave a concrete example");
  };

  it("returns quotes only until the last competency is scored, then the fit, narrative, scores and rationales", async () => {
    let c = await completed();
    while (secondRatingDraw(c.id) < SECOND_RATING_SHARE) c = await completed(); // a drawn interview is covered by the second-rater test
    await signInAs(userA.email, userA.id);
    let v = (await getReviewView(db, c.id, viewerA()))!;
    hidden(v);
    expect(v.unrated).toEqual(compIds);
    for (const id of compIds.slice(0, -1)) await setReviewerScore(c.id, id, fd({ score: "4" }));
    v = (await getReviewView(db, c.id, viewerA()))!;
    hidden(v);
    expect(v.unrated).toEqual([compIds.at(-1)]);
    expect(await db.select().from(aiViews).where(eq(aiViews.candidateId, c.id))).toHaveLength(0);
    await setReviewerScore(c.id, compIds.at(-1)!, fd({ score: "4" }));
    v = (await getReviewView(db, c.id, viewerA()))!;
    expect(v.unrated).toEqual([]);
    expect(v.aiVisible).toBe(true);
    expect(v.overall).toMatchObject({ band: "solid", weightedScore: 3.62, coverage: 1, strengths: ["Clear examples"], gaps: ["Little on stakeholders"] });
    expect(v.overall?.summary).toMatch(/summary/);
    expect(v.competencies.map((x) => x.ai?.score)).toEqual(report().competencies.map((x) => x.score));
    expect(v.competencies.every((x) => x.ai?.rationale === "Gave a concrete example.")).toBe(true);
    // Revealing it is an exposure: the first time is recorded, so later ratings are told apart in the agreement figures.
    expect(await db.select().from(aiViews).where(eq(aiViews.candidateId, c.id))).toHaveLength(1);
    // Another reviewer who has scored nothing still sees no AI numbers.
    hidden((await getReviewView(db, c.id, viewerB()))!);
  });

  it("a cleared score counts as not scored, so the assessment closes again until it is scored", async () => {
    let c = await completed();
    while (secondRatingDraw(c.id) < SECOND_RATING_SHARE) c = await completed();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id, "3");
    expect((await getReviewView(db, c.id, viewerA()))!.aiVisible).toBe(true);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "" }));
    const v = (await getReviewView(db, c.id, viewerA()))!;
    expect(v.unrated).toEqual([compIds[0]]);
    hidden(v);
  });

  it("Assisted shows the AI's assessment at once, to anyone", async () => {
    const c = await completed("jobA");
    const v = (await getReviewView(db, c.id, viewerB()))!;
    expect(v.aiVisible).toBe(true);
    expect(v.overall?.band).toBe("solid");
    expect(v.overall?.weightedScore).toBe(3.62);
    expect(v.competencies.map((x) => x.ai?.score)).toEqual(report().competencies.map((x) => x.score));
    expect(v.overall?.summary).toMatch(/summary/);
  });

  it("every existing and new job defaults to rate_first", async () => {
    const [j] = await db.select().from(jobs).where(eq(jobs.id, "job1"));
    expect(j!.reviewMode).toBe("rate_first");
  });

  it("assessmentView is a pure function of its inputs", async () => {
    const c = await completed();
    const [job] = await db.select().from(jobs).where(eq(jobs.id, "job1"));
    const view = assessmentView(job!, c, report(), [], viewerA());
    expect(view.aiVisible).toBe(false);
    expect(JSON.stringify(view)).not.toContain("3.62");
    expect(JSON.stringify(view)).not.toContain("solid");
    expect(assessmentView({ ...job!, reviewMode: "assisted" }, c, report(), [], viewerA()).overall?.band).toBe("solid");
    // Rate first: every competency scored by this viewer opens it; the same scores from someone else do not.
    const rows = (who: { email: string; userId: string | null }, role: "first" | "second" = "first") =>
      compIds.map((competencyId, i) => ({ id: `r${i}${role}`, competencyId, score: 3, raterEmail: who.email, raterUserId: who.userId, role, createdAt: t0 }));
    expect(assessmentView(job!, c, report(), rows(viewerA()), viewerA()).overall?.band).toBe("solid");
    expect(assessmentView(job!, c, report(), rows(viewerB()), viewerA()).aiVisible).toBe(false);
    // Whoever may still give the blind second rating sees nothing, in either mode; the first rater does.
    const drawn = { ...c, secondRating: "requested" as const };
    expect(assessmentView({ ...job!, reviewMode: "assisted" }, drawn, report(), rows(viewerA()), viewerB()).aiVisible).toBe(false);
    expect(assessmentView({ ...job!, reviewMode: "assisted" }, drawn, report(), [...rows(viewerA()), ...rows(viewerB(), "second")], viewerB()).aiVisible).toBe(false);
    expect(assessmentView({ ...job!, reviewMode: "assisted" }, drawn, report(), rows(viewerA()), viewerA()).aiVisible).toBe(true);
  });

  it("records sawAiAt once, the first time numbers are returned; later ratings carry it, earlier ones do not", async () => {
    const c = await completed("jobA");
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "3" })); // before any view
    const t1 = new Date("2026-12-14T10:00:00Z");
    const t2 = new Date("2026-12-14T11:00:00Z");
    await getReviewView(db, c.id, viewerA(), { now: t1 });
    await getReviewView(db, c.id, viewerA(), { now: t2 });
    const views = await db.select().from(aiViews).where(eq(aiViews.candidateId, c.id));
    expect(views).toHaveLength(1);
    expect(views[0]!.firstAt.getTime()).toBe(t1.getTime());
    await setReviewerScore(c.id, compIds[1]!, fd({ score: "5" })); // after the view
    const all = await db.select().from(ratings).where(eq(ratings.candidateId, c.id));
    expect(all.find((r) => r.competencyId === compIds[0])!.sawAiAt).toBeNull();
    expect(all.find((r) => r.competencyId === compIds[1])!.sawAiAt!.getTime()).toBe(t1.getTime());
  });

  it("another viewer's first view is recorded separately", async () => {
    const c = await completed("jobA");
    await getReviewView(db, c.id, viewerA(), { now: t0 });
    await getReviewView(db, c.id, viewerB(), { now: t0 });
    expect(await db.select().from(aiViews).where(eq(aiViews.candidateId, c.id))).toHaveLength(2);
  });
});

describe("the ratings ledger", () => {
  it("is append-only: saving again adds a row, the latest wins, and nothing is updated", async () => {
    // Not drawn for a second rating: a drawn interview never gets the JSON mirror (covered in p2-review-fix1.test.ts).
    let c = await completed();
    while (secondRatingDraw(c.id) < SECOND_RATING_SHARE) c = await completed();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "2" }));
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "4" }));
    const rows = await db.select().from(ratings).where(eq(ratings.candidateId, c.id));
    expect(rows.map((r) => r.score).sort()).toEqual([2, 4]);
    const v = (await getReviewView(db, c.id, viewerA()))!;
    expect(v.myRatings.find((r) => r.competencyId === compIds[0])?.score).toBe(4);
    // The legacy JSON still follows the latest value, for the pages that read it.
    expect((await db.select().from(candidates).where(eq(candidates.id, c.id)))[0]!.reviewerScores).toEqual({ [compIds[0]!]: 4 });
    expect(rows[0]).toMatchObject({ role: "first", raterEmail: userA.email, raterUserId: userA.id, jobId: "job1" });
  });

  it("stores a cleared score as a null rating (no evidence) and keeps the form key and audit action", async () => {
    const c = await completed();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "" }));
    const [row] = await db.select().from(ratings).where(eq(ratings.candidateId, c.id));
    expect(row!.score).toBeNull();
    const trail = (await db.select().from(auditLog).where(eq(auditLog.candidateId, c.id))).filter((a) => a.action === "reviewer_score_set");
    expect(trail).toHaveLength(1);
  });

  it("audits a rating without the score value", async () => {
    const c = await completed();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "5" }));
    const [a] = (await db.select().from(auditLog).where(eq(auditLog.candidateId, c.id))).filter((x) => x.action === "reviewer_score_set");
    expect(a!.detail).toBe(compIds[0]);
    expect(a!.detail).not.toMatch(/5/);
  });

  it("rejects scores outside 1-5 and unknown competencies, writing nothing", async () => {
    const c = await completed();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "9" }));
    await setReviewerScore(c.id, "nope", fd({ score: "3" }));
    expect(await db.select().from(ratings).where(eq(ratings.candidateId, c.id))).toHaveLength(0);
  });
});

describe("blind second rating", () => {
  async function requestedCandidate() {
    // Find a candidate id whose draw selects it, so the test does not depend on luck.
    for (let i = 0; i < 200; i++) {
      const c = await completed();
      if (secondRatingDraw(c.id) < SECOND_RATING_SHARE) return c;
    }
    throw new Error("no drawn candidate in 200 tries");
  }

  it("the draw is reproducible, uniform enough, and about the configured share over 1,000 ids", () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `candidate-${i}`);
    const first = ids.map(secondRatingDraw);
    expect(ids.map(secondRatingDraw)).toEqual(first);
    for (const u of first) expect(u >= 0 && u < 1).toBe(true);
    const picked = first.filter((u) => u < SECOND_RATING_SHARE).length;
    expect(picked).toBeGreaterThan(160);
    expect(picked).toBeLessThan(240);
    expect(SECOND_RATING_SHARE).toBe(0.2);
  });

  it("the first rating records the draw once and requests a second rating for a drawn interview", async () => {
    const c = await requestedCandidate();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "3" }));
    const row = (await db.select().from(candidates).where(eq(candidates.id, c.id)))[0]!;
    expect(row.secondRatingDraw).toBe(secondRatingDraw(c.id));
    expect(row.secondRating).toBe("requested");
    await setReviewerScore(c.id, compIds[1]!, fd({ score: "3" }));
    expect((await db.select().from(candidates).where(eq(candidates.id, c.id)))[0]!.secondRatingDraw).toBe(secondRatingDraw(c.id));
  });

  it("an interview not drawn is never requested", async () => {
    let c = await completed();
    while (secondRatingDraw(c.id) < SECOND_RATING_SHARE) c = await completed();
    await signInAs(userA.email, userA.id);
    await setReviewerScore(c.id, compIds[0]!, fd({ score: "3" }));
    expect((await db.select().from(candidates).where(eq(candidates.id, c.id)))[0]!.secondRating).toBeNull();
  });

  it("the second rater sees no first scores and no AI numbers, and the interview is marked done after their last score", async () => {
    const c = await requestedCandidate();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id, "2");
    await signInAs(userB.email, userB.id);
    let v = (await getReviewView(db, c.id, viewerB()))!;
    expect(v.canSecondRate).toBe(true);
    expect(v.aiVisible).toBe(false);
    expect(v.myRatings).toEqual([]);
    expect(JSON.stringify(v)).not.toContain("3.62");
    for (let i = 0; i < compIds.length - 1; i++) await saveSecondRating(c.id, compIds[i]!, fd({ score: "4" }));
    v = (await getReviewView(db, c.id, viewerB()))!;
    expect(v.aiVisible).toBe(false);
    expect(v.unrated).toEqual([compIds.at(-1)]);
    expect(v.myRatings.every((r) => r.score === 4 && r.role === "second")).toBe(true);
    expect(v.secondRating).toBe("requested");
    await saveSecondRating(c.id, compIds.at(-1)!, fd({ score: "5" }));
    v = (await getReviewView(db, c.id, viewerB()))!;
    // The second rating is done and every competency carries this person's score: Rate first opens the AI's assessment.
    expect(v.secondRating).toBe("done");
    expect(v.aiVisible).toBe(true);
    expect(v.overall?.band).toBe("solid");
    // The first rater's numbers are never in the second rater's view.
    expect(v.myRatings.some((r) => r.score === 2)).toBe(false);
    const rows = await db.select().from(ratings).where(eq(ratings.candidateId, c.id));
    expect(rows.filter((r) => r.role === "second")).toHaveLength(compIds.length);
    const trail = (await db.select().from(auditLog).where(eq(auditLog.candidateId, c.id))).filter((a) => a.action === "second_rating_saved");
    expect(trail).toHaveLength(compIds.length);
    for (const a of trail) expect(a.detail).toMatch(/^[a-z0-9_-]+$/i);
  });

  it("the second rater must be a different person from the first", async () => {
    const c = await requestedCandidate();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id);
    await saveSecondRating(c.id, compIds[0]!, fd({ score: "3" }));
    expect((await db.select().from(ratings).where(eq(ratings.candidateId, c.id))).filter((r) => r.role === "second")).toHaveLength(0);
    expect((await getReviewView(db, c.id, viewerA()))!.canSecondRate).toBe(false);
  });

  it("without a user id, the same email is the same person", async () => {
    const c = await requestedCandidate();
    await signInAs(ENV_EMAIL, null);
    await rateAll(c.id);
    await saveSecondRating(c.id, compIds[0]!, fd({ score: "3" }));
    expect((await db.select().from(ratings).where(eq(ratings.candidateId, c.id))).filter((r) => r.role === "second")).toHaveLength(0);
  });

  it("a second rater cannot also act as a first rater on that interview", async () => {
    const c = await requestedCandidate();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id);
    await signInAs(userB.email, userB.id);
    await saveSecondRating(c.id, compIds[0]!, fd({ score: "3" }));
    await setReviewerScore(c.id, compIds[1]!, fd({ score: "3" }));
    const mine = (await db.select().from(ratings).where(eq(ratings.candidateId, c.id))).filter((r) => r.raterEmail === userB.email);
    expect(mine.map((r) => r.role)).toEqual(["second"]);
  });

  it("a second rating needs a request: refused when none was drawn, or the interview is not completed", async () => {
    let c = await completed();
    while (secondRatingDraw(c.id) < SECOND_RATING_SHARE) c = await completed();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id);
    await signInAs(userB.email, userB.id);
    await saveSecondRating(c.id, compIds[0]!, fd({ score: "3" }));
    expect((await db.select().from(ratings).where(eq(ratings.candidateId, c.id))).filter((r) => r.role === "second")).toHaveLength(0);
  });
});

describe("review mode", () => {
  it("only an administrator can change it, and it is audited", async () => {
    const [before] = await db.select().from(jobs).where(eq(jobs.id, "job1"));
    await signInAs(userA.email, userA.id); // a recruiter
    const refused = await setReviewMode("job1", "assisted");
    expect(refused.ok).toBe(false);
    expect((await db.select().from(jobs).where(eq(jobs.id, "job1")))[0]!.reviewMode).toBe(before!.reviewMode);

    await signInAs(ENV_EMAIL, null); // administrator
    const done = await setReviewMode("job1", "assisted");
    expect(done.ok).toBe(true);
    expect((await db.select().from(jobs).where(eq(jobs.id, "job1")))[0]!.reviewMode).toBe("assisted");
    const trail = (await db.select().from(auditLog).where(eq(auditLog.jobId, "job1"))).filter((a) => a.action === "review_mode_changed");
    expect(trail.at(-1)).toMatchObject({ actor: ENV_EMAIL, detail: "assisted" });
    await setReviewMode("job1", "rate_first");
    expect((await db.select().from(jobs).where(eq(jobs.id, "job1")))[0]!.reviewMode).toBe("rate_first");
    expect((await setReviewMode("job1", "nonsense" as never)).ok).toBe(false);
    expect((await setReviewMode("missing", "assisted")).ok).toBe(false);
  });
});

describe("compare data respects the rule", () => {
  it("in Rate first returns AI numbers only for an interview this viewer has scored in full, and a viewer's own ratings only", async () => {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, "job1"));
    let c = await completed();
    while (secondRatingDraw(c.id) < SECOND_RATING_SHARE) c = await completed();
    await signInAs(userA.email, userA.id);
    const rowOf = async (viewer: { email: string; userId: string }) => (await comparison(db, job!, viewer)).rows.find((r) => r.candidate.id === c.id)!;
    let row = await rowOf(viewerA());
    expect(row.aiVisible).toBe(false);
    expect(row.report).toBeNull();
    expect(row.hasReport).toBe(true);
    expect(row.cells.every((x) => x.ai === null && x.reviewer === null)).toBe(true);
    await rateAll(c.id, "2");
    row = await rowOf(viewerA());
    expect(row.aiVisible).toBe(true);
    expect(row.report?.band).toBe("solid");
    expect(row.cells.map((x) => x.ai)).toEqual(report().competencies.map((x) => x.score));
    expect(row.cells.every((x) => x.reviewer === 2)).toBe(true);
    // B has rated nothing: sees neither A's ratings nor the AI's numbers.
    const other = await rowOf(viewerB());
    expect(other.aiVisible).toBe(false);
    expect(other.cells.every((x) => x.ai === null && x.reviewer === null)).toBe(true);
  });

  it("fails closed with no viewer", async () => {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, "job1"));
    const { rows } = await comparison(db, job!);
    for (const r of rows) {
      expect(r.aiVisible).toBe(false);
      expect(r.report).toBeNull();
    }
  });

  it("Assisted jobs show the numbers, and note that the viewer saw them", async () => {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, "jobA"));
    const c = await completed("jobA");
    const { rows } = await comparison(db, job!, viewerB());
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      // B rated none of these first, so an interview waiting for its blind second rating stays blind to B, as on the review page.
      const blind = r.candidate.secondRating === "requested";
      expect(r.aiVisible, r.candidate.name).toBe(!blind);
      expect(r.report?.band).toBe(blind ? undefined : "solid");
    }
    expect(rows.find((r) => r.candidate.id === c.id)!.aiVisible).toBe(true);
    expect(await db.select().from(aiViews).where(eq(aiViews.candidateId, c.id))).toHaveLength(1);
  });
});

describe("erasure of review data", () => {
  it("leaves zero rows in the ledger, view and AI tables, clears the second-rating fields, and keeps snapshot rows", async () => {
    const c = await completed("jobA");
    const other = await completed("jobA");
    await signInAs(userA.email, userA.id);
    await rateAll(c.id);
    await rateAll(other.id);
    await getReviewView(db, c.id, viewerA());
    expect(await db.select().from(aiViews).where(eq(aiViews.candidateId, c.id))).toHaveLength(1);
    await db.insert(agreementSnapshots).values({ id: "snap1", periodStart: "2026-11-14", periodEnd: "2026-12-14", competencyId: "*", statistic: "icc_2_1", nPairs: 40, raters: 2, estimate: 0.5, ciLow: 0.3, ciHigh: 0.7, retentionDays: 30, createdAt: t0 });
    const snapsBefore = await db.select().from(agreementSnapshots);

    expect(await deleteCandidateData(db, c.id, "recruiter", "deleted by recruiter", false)).toBe(true);

    // Every table the classification says is deleted holds nothing for this candidate.
    const tables = await import("@/lib/db/schema");
    for (const [name, treatment] of Object.entries(RELATED_TABLES)) {
      if (treatment.treatment !== "deleted") continue;
      const table = (tables as unknown as Record<string, { candidateId: Parameters<typeof eq>[0] }>)[name]!;
      const left = await db.select().from(table as never).where(eq(table.candidateId, c.id));
      expect(left, name).toHaveLength(0);
    }
    expect(await db.select().from(ratings).where(eq(ratings.candidateId, c.id))).toHaveLength(0);
    expect(await db.select().from(aiViews).where(eq(aiViews.candidateId, c.id))).toHaveLength(0);
    const after = (await db.select().from(candidates).where(eq(candidates.id, c.id)))[0]!;
    expect([after.secondRating, after.secondRatingDraw]).toEqual([null, null]);
    expect(await db.select().from(agreementSnapshots)).toEqual(snapsBefore);
    // The other candidate's ledger is untouched.
    expect((await db.select().from(ratings).where(eq(ratings.candidateId, other.id))).length).toBe(compIds.length);
  });

  it("writes one restore-log line with the pseudonym and the time, never the id or the name", async () => {
    const c = await completed();
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...a) => void lines.push(a.map(String).join(" ")));
    await deleteCandidateData(db, c.id, "recruiter", "deleted by recruiter", false);
    spy.mockRestore();
    const erased = lines.filter((l) => l.includes("retention.erased"));
    expect(erased).toHaveLength(1);
    const parsed = JSON.parse(erased[0]!);
    expect(parsed.pseudonym).toMatch(/^erased_/);
    expect(typeof parsed.at).toBe("string");
    expect(erased[0]).not.toContain(c.id);
    expect(erased[0]).not.toContain(c.name);
  });
});

describe("exports respect the rule", () => {
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const csv = async (jobId: string) => (await jobExport(new Request("http://x"), params(jobId))).text();
  const rowFor = (text: string, name: string) => text.split("\n").find((l) => l.startsWith(name)) ?? "";

  it("job export in Rate first: fit, weighted score and AI scores are blank until the exporting person has scored that candidate in full", async () => {
    const c = await completed();
    await signInAs(userA.email, userA.id);
    let line = rowFor(await csv("job1"), c.name);
    expect(line).toBeTruthy();
    expect(line).not.toContain("3.62");
    expect(line).not.toContain(BAND_LABELS.solid.label);
    await rateAll(c.id, "2");
    line = rowFor(await csv("job1"), c.name);
    expect(line).toContain("3.62");
    expect(line).toContain(BAND_LABELS.solid.label);
    // The exporting person's own ratings are there; B's file has none of them, and no AI numbers either.
    expect(line.split(",").filter((x) => x === "2").length).toBe(compIds.length);
    await signInAs(userB.email, userB.id);
    const other = rowFor(await csv("job1"), c.name);
    expect(other.split(",").filter((x) => x === "2")).toHaveLength(0);
    expect(other).not.toContain("3.62");
  });

  it("job export keeps a scorecard-source column that does not depend on visibility", async () => {
    const c = await completed();
    await signInAs(userB.email, userB.id);
    expect(rowFor(await csv("job1"), c.name)).toContain("test-model");
  });

  it("an Assisted job exports the numbers", async () => {
    const c = await completed("jobA");
    await signInAs(userB.email, userB.id);
    const line = rowFor(await csv("jobA"), c.name);
    expect(line).toContain("3.62");
    expect(line).toContain(BAND_LABELS.solid.label);
  });

  it("candidate export in Rate first: AI numbers and rationale only once the exporting person has scored every competency, quotes always; own ratings only", async () => {
    // An interview not drawn for a blind second rating: for a drawn one the second rater's copy has no quotes (item 9, p2-review-fix1.test.ts).
    let c = await completed();
    while (secondRatingDraw(c.id) < SECOND_RATING_SHARE) c = await completed();
    await signInAs(userA.email, userA.id);
    const body = async () => JSON.parse(await (await candidateExport(new Request("http://x"), params(c.id))).text());
    const withheld = (packet: { aiAssessment: unknown }) => {
      const text = JSON.stringify(packet.aiAssessment);
      expect(text).not.toContain("3.62");
      expect(text).not.toContain("solid");
      expect(text).not.toContain("Gave a concrete example.");
      expect(text).toContain("I led the migration");
    };
    let packet = await body();
    withheld(packet);
    expect(packet.aiAssessment.producedBy).toBe("test-model");
    await rateAll(c.id, "5");
    packet = await body();
    expect(packet.aiAssessment.band).toBe("solid");
    expect(packet.aiAssessment.weightedScore).toBe(3.62);
    expect(packet.aiAssessment.withheld).toBeUndefined();
    expect(Object.values(packet.humanReview.reviewerScores as Record<string, number>)).toEqual(compIds.map(() => 5));
    await signInAs(userB.email, userB.id);
    packet = await body();
    withheld(packet);
    expect(packet.humanReview.reviewerScores ?? {}).toEqual({});
  });

  it("candidate export in Assisted returns the full report", async () => {
    const c = await completed("jobA");
    await signInAs(userB.email, userB.id);
    const packet = JSON.parse(await (await candidateExport(new Request("http://x"), params(c.id))).text());
    expect(packet.aiAssessment.weightedScore).toBe(3.62);
    expect(packet.aiAssessment.band).toBe("solid");
  });

  it("candidate export hides scores that older audit rows carried in their detail", async () => {
    const c = await completed();
    await db.insert(auditLog).values({ actor: "old@example.com", action: "reviewer_score_set", candidateId: c.id, jobId: "job1", detail: "someone: 4", createdAt: t0 });
    await signInAs(userB.email, userB.id);
    const packet = JSON.parse(await (await candidateExport(new Request("http://x"), params(c.id))).text());
    const old = packet.activity.find((a: { action: string }) => a.action === "reviewer_score_set");
    expect(old.detail).toBeNull();
  });
});

describe("agreement report from the ledger", () => {
  const month = (m: number, day = 10) => new Date(Date.UTC(2026, m - 1, day, 12));
  const T = (id: string, competencyId: string, role: "first" | "second", raterEmail: string, score: number | null, createdAt: Date, sawAiAt: Date | null = null) =>
    ({ id: `${id}-${competencyId}-${role}-${createdAt.getTime()}`, candidateId: id, jobId: "jobG", competencyId, score, raterEmail, raterUserId: null, role, sawAiAt, createdAt }) as const;

  beforeAll(async () => {
    // Assisted, so the AI scores of its interviews are kept for the AI-minus-first figure.
    await db.insert(jobs).values({ id: "jobG", ...jobInput, language: "en-US", status: "published", guide, reviewMode: "assisted", createdAt: t0, updatedAt: t0 });
  });

  /** An interview with ratings written straight into the ledger, in the given month. */
  async function ledgerCandidate(i: number, m: number, first: number, second: number | null, ai: number | null, extra: (typeof ratings.$inferInsert)[] = []) {
    const { candidate } = await createInvite(db, { jobId: "jobG", name: `Led ${i}`, email: `led${i}@example.com`, ttlDays: 7, now: t0 });
    await db.update(candidates).set({ status: "completed" }).where(eq(candidates.id, candidate.id));
    if (ai !== null) await db.insert(reports).values({ candidateId: candidate.id, report: { ...report(), competencies: report().competencies.map((c) => ({ ...c, score: ai })) }, source: "test-model", createdAt: t0 });
    const k = compIds[0]!;
    await db.insert(ratings).values([T(candidate.id, k, "first", "first@example.com", first, month(m)), ...(second === null ? [] : [T(candidate.id, k, "second", "second@example.com", second, month(m, 11))]), ...extra.map((x) => ({ ...x, candidateId: candidate.id }))]);
    return candidate;
  }

  it("uses each rater's latest rating saved before they saw AI numbers, and counts the later ones as excluded", async () => {
    const before = (await collectPairs(db)).rows.length;
    const c = await ledgerCandidate(1, 9, 2, 3, 4, [
      T("x", compIds[0]!, "first", "first@example.com", 3, month(9, 12)), // a later rating, still before the AI was seen: it wins
      T("x", compIds[0]!, "first", "first@example.com", 5, month(9, 13), month(9, 12)), // saved after seeing the AI: excluded
    ]);
    const { rows, excludedAfterExposure } = await collectPairs(db);
    const mine = rows.filter((r) => r.candidate === c.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ competencyId: compIds[0], first: 3, second: 3, ai: 4 });
    expect(rows.length).toBe(before + 1);
    expect(excludedAfterExposure).toBeGreaterThanOrEqual(1);
  });

  it("a rating saved after the rater saw the AI never counts, even if it is the only one", async () => {
    const c = await ledgerCandidate(2, 9, 2, 3, 4);
    await db.delete(ratings).where(eq(ratings.candidateId, c.id));
    await db.insert(ratings).values(T(c.id, compIds[0]!, "first", "first@example.com", 4, month(9), month(9, 9)));
    const { rows } = await collectPairs(db);
    expect(rows.filter((r) => r.candidate === c.id)).toHaveLength(0);
  });

  it("builds the report: below the minimum it says insufficient data, with the rolling-window note", async () => {
    const report = await buildAgreementReport(db, new Date("2026-12-14T00:00:00Z"));
    const pooled = report.groups.find((g) => g.competencyId === "*")!;
    expect(pooled.icc.status).toBe("insufficient_data");
    expect(report.retentionDays).toBeGreaterThan(0);
    expect(report.note).toMatch(/rolling window/);
  });

  it("writes monthly moment snapshots for closed months only, merged to at least 5 pairs, without any candidate id or text", async () => {
    // 6 in September, 3 in October (merged into September's series end), 4 in November, 2 in December (current month: never stored).
    for (let i = 0; i < 6; i++) await ledgerCandidate(10 + i, 9, 1 + (i % 5), 1 + ((i + 1) % 5), 3);
    for (let i = 0; i < 3; i++) await ledgerCandidate(20 + i, 10, 2 + (i % 3), 2 + (i % 2), 3);
    for (let i = 0; i < 4; i++) await ledgerCandidate(30 + i, 11, 3, 3 + (i % 2), 3);
    for (let i = 0; i < 2; i++) await ledgerCandidate(40 + i, 12, 3, 4, 3);
    const now = new Date("2026-12-14T00:00:00Z");
    await db.delete(agreementSnapshots);
    await writeSnapshots(db, now);
    const snaps = await db.select().from(agreementSnapshots);
    expect(snaps.length).toBeGreaterThan(0);
    const icc = snaps.filter((x) => x.competencyId === compIds[0] && x.statistic === "icc_2_1").sort((a, b) => a.periodStart.localeCompare(b.periodStart));
    expect(icc.every((x) => x.nPairs >= 5)).toBe(true);
    expect(icc.every((x) => x.periodEnd < "2026-12")).toBe(true);
    // Every pair of the closed months is in exactly one stored period (nothing is lost or counted twice).
    const closedPairs = (await collectPairs(db)).rows.filter((r) => r.competencyId === compIds[0] && r.second !== null && r.at < new Date("2026-12-01T00:00:00Z")).length;
    expect(icc.reduce((sum, x) => sum + x.nPairs, 0)).toBe(closedPairs);
    // No identifying text anywhere in the rows.
    const dump = JSON.stringify(snaps);
    expect(dump).not.toContain("@example.com");
    for (const x of snaps) expect(Object.keys(x).sort()).toEqual(["ciHigh", "ciLow", "competencyId", "createdAt", "estimate", "id", "nPairs", "periodEnd", "periodStart", "raters", "retentionDays", "sa", "saa", "sab", "sb", "sbb", "statistic"].sort());
    // Write-once: running again changes nothing.
    const before = await db.select().from(agreementSnapshots);
    await writeSnapshots(db, now);
    expect(await db.select().from(agreementSnapshots)).toEqual(before);
  });

  it("snapshot moment sums reproduce the figures: ICC from the stored sums equals ICC from the pairs", async () => {
    const { iccFromMoments } = await import("@/lib/review/agreement");
    const rows = await db.select().from(agreementSnapshots);
    const one = rows.find((x) => x.competencyId === compIds[0] && x.statistic === "icc_2_1")!;
    const { rows: pairs } = await collectPairs(db);
    const inPeriod = pairs.filter((r) => r.competencyId === compIds[0] && r.second !== null && `${r.at.getUTCFullYear()}-${String(r.at.getUTCMonth() + 1).padStart(2, "0")}` >= one.periodStart && `${r.at.getUTCFullYear()}-${String(r.at.getUTCMonth() + 1).padStart(2, "0")}` <= one.periodEnd);
    expect(inPeriod.length).toBe(one.nPairs);
    const direct = iccFromMoments({ n: inPeriod.length, sa: inPeriod.reduce((s, r) => s + r.first, 0), sb: inPeriod.reduce((s, r) => s + r.second!, 0), saa: inPeriod.reduce((s, r) => s + r.first ** 2, 0), sbb: inPeriod.reduce((s, r) => s + r.second! ** 2, 0), sab: inPeriod.reduce((s, r) => s + r.first * r.second!, 0) });
    const stored = iccFromMoments({ n: one.nPairs, sa: one.sa, sb: one.sb, saa: one.saa, sbb: one.sbb, sab: one.sab });
    expect(stored).toBeCloseTo(direct as number, 9);
  });

  it("the CSV route: signed-out 401, recruiter 403, administrator gets a no-store CSV with the window note", async () => {
    jar.map.clear();
    expect((await agreementRoute()).status).toBe(401);
    await signInAs(userA.email, userA.id);
    expect((await agreementRoute()).status).toBe(403);
    await signInAs(ENV_EMAIL, null);
    const res = await agreementRoute();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Content-Type")).toMatch(/text\/csv/);
    const text = await res.text();
    expect(text).toMatch(/rolling window/);
    expect(text).toMatch(/icc_2_1/);
    expect(text).toMatch(/ai_minus_first/);
    expect(text).not.toContain("@example.com");
  });

  it("the second-rating queue lists requested interviews to someone who did not rate them first, and nothing from the first rater", async () => {
    let c = await completed();
    while (secondRatingDraw(c.id) >= SECOND_RATING_SHARE) c = await completed();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id, "2");
    const forB = await secondRatingQueue(db, viewerB());
    const item = forB.find((q) => q.candidateId === c.id)!;
    expect(item).toBeTruthy();
    expect(Object.keys(item).sort()).toEqual(["candidateId", "candidateName", "completedAt", "jobId", "jobTitle"]);
    expect((await secondRatingQueue(db, viewerA())).some((q) => q.candidateId === c.id)).toBe(false);
  });

  describe("snapshots are written by maintenance, without the CSV route", () => {
    const NOW = new Date("2026-12-14T10:00:00Z");
    const freeLease = () => db.delete(rateLimits).where(eq(rateLimits.key, "maintenance:lease:recruiter"));

    it("the recruiter step writes every closed month once, and nothing for the open month", async () => {
      await db.delete(agreementSnapshots);
      await freeLease();
      expect(await maybeRunMaintenance(db, "recruiter", { now: NOW })).toBe(true);
      const first = await db.select().from(agreementSnapshots);
      expect(first.length).toBeGreaterThan(0);
      expect(first.every((x) => x.periodEnd < "2026-12")).toBe(true);
      expect(first.some((x) => x.competencyId === compIds[0] && x.statistic === "icc_2_1" && x.nPairs >= 5)).toBe(true);
      // Idempotent: a second run in a later window changes nothing.
      await db.delete(rateLimits).where(eq(rateLimits.key, "maintenance:lease:recruiter"));
      expect(await maybeRunMaintenance(db, "recruiter", { now: new Date(NOW.getTime() + 60 * 60 * 1000) })).toBe(true);
      const second = await db.select().from(agreementSnapshots);
      expect(second).toEqual(first);
    });

    it("the daily runMaintenance writes them too", async () => {
      await db.delete(agreementSnapshots);
      await runMaintenance(db, "system", NOW);
      const rows = await db.select().from(agreementSnapshots);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((x) => x.periodEnd < "2026-12")).toBe(true);
      const before = rows;
      await runMaintenance(db, "system", NOW);
      expect(await db.select().from(agreementSnapshots)).toEqual(before);
    });

    it("snapshots are taken before the purge, so a month's ratings are kept as sums when erasure removes them", async () => {
      await db.delete(agreementSnapshots);
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const c = await ledgerCandidate(60 + i, 8, 1 + (i % 5), 2 + (i % 4), null);
        await db.update(candidates).set({ purgeAfter: new Date("2026-12-01T00:00:00Z") }).where(eq(candidates.id, c.id));
        ids.push(c.id);
      }
      await freeLease();
      expect(await maybeRunMaintenance(db, "recruiter", { now: NOW })).toBe(true);
      // Erased by the purge step...
      for (const id of ids) expect(await db.select().from(ratings).where(eq(ratings.candidateId, id))).toHaveLength(0);
      // ...but the August aggregate was written first.
      const aug = (await db.select().from(agreementSnapshots)).filter((x) => x.periodStart === "2026-08" && x.competencyId === compIds[0] && x.statistic === "icc_2_1");
      expect(aug).toHaveLength(1);
      expect(aug[0]!.nPairs).toBe(5);
      expect(JSON.stringify(aug)).not.toContain(ids[0]!);
    });
  });
});
