// The AI assessment is written only when a reviewer asks for it, once, and is reused after that.
//   npx vitest run tests/sysdesign/assessment-on-demand.test.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// No live model: the call is counted, can be held open, and can fail with a reason.
const model = vi.hoisted(() => ({ calls: 0, gate: null as Promise<void> | null, fail: null as "failed" | "rate_limited" | null, ids: [] as string[] }));
vi.mock("@/lib/llm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/llm")>();
  return {
    ...actual,
    generateStructured: vi.fn(async () => {
      model.calls += 1;
      if (model.gate) await model.gate;
      if (model.fail) throw new actual.LlmUnavailable(model.fail);
      const competencies = model.ids.map((competencyId) => ({ competencyId, score: 4, rationale: "Led the team through a measured redesign.", evidence: [{ quote: "I led a team of five engineers" }] }));
      return { data: { summary: "Clear ownership of a delivery with a measured result.", competencies, strengths: ["Led a team of five"], gaps: [] }, source: "claude:test" };
    }),
  };
});
// requireRecruiter starts the recruiter-side maintenance after the response; there is no request here.
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));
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

import { requestAssessment } from "@/app/dashboard/candidates/[id]/actions";
import { authenticate, startSession } from "@/lib/auth";
import { getDb, type Db } from "@/lib/db";
import { aiViews, candidates, jobs, reports, turns } from "@/lib/db/schema";
import { allCompetencies } from "@/lib/guide/schema";
import { templateGuide } from "@/lib/guide/mock";
import { finalize } from "@/lib/interview/session";
import { initialState } from "@/lib/interview/state";
import { consumeInvite, createInvite } from "@/lib/invite";
import { runMaintenance } from "@/lib/maintenance";
import { REPORT_CLAIM_MS, REPORT_ERRORS, ensureReport } from "@/lib/report/generate";
import { saveRating } from "@/lib/review/ledger";

const ENV_EMAIL = "lead@example.com";
const ENV_PASSWORD = "on-demand-password-1";
const input = { title: "Platform Engineer", description: "Services and reliability.", seniority: "Senior", lengthMinutes: 20 };
const guide = templateGuide(input);
let db: Db;

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "interviewer-on-demand-"));
  process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
  process.env.RECRUITER_EMAIL = ENV_EMAIL;
  const salt = randomBytes(16);
  process.env.RECRUITER_PASSWORD_HASH = `${salt.toString("hex")}:${scryptSync(ENV_PASSWORD, salt, 64).toString("hex")}`;
  process.env.SESSION_SECRET = "y".repeat(40);
  process.env.ANTHROPIC_API_KEY = "sk-test-not-a-real-key"; // a model is configured; the call itself is mocked
  (globalThis as { __interviewerDb?: unknown }).__interviewerDb = undefined;
  db = await getDb();
  model.ids = allCompetencies(guide).map((c) => c.id);
  const now = new Date();
  await db.insert(jobs).values([
    { id: "assisted", ...input, language: "en-US", status: "published", reviewMode: "assisted", guide, createdAt: now, updatedAt: now },
    { id: "rate-first", ...input, language: "en-US", status: "published", reviewMode: "rate_first", guide, createdAt: now, updatedAt: now },
  ]);
});

beforeEach(() => {
  model.calls = 0;
  model.gate = null;
  model.fail = null;
  jar.map.clear();
});

let seq = 0;
async function finished(jobId = "assisted", extra: Partial<typeof candidates.$inferInsert> = {}) {
  const { candidate } = await createInvite(db, { jobId, name: "Ari Tan", email: `ari${++seq}@example.com`, ttlDays: 7 });
  const roundId = guide.rounds[0]!.id;
  await db.insert(turns).values([
    { candidateId: candidate.id, seq: 1, role: "interviewer", roundId, text: "Tell me about a delivery you led.", tMs: 0 },
    { candidateId: candidate.id, seq: 2, role: "candidate", roundId, text: "I led a team of five engineers and we cut page load time by 40 percent.", tMs: 1000, source: "voice" },
  ]);
  await db.update(candidates).set({ status: "completed", completedAt: new Date(), ...extra }).where(eq(candidates.id, candidate.id));
  return candidate.id;
}
const row = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!;
const stored = (id: string) => db.select().from(reports).where(eq(reports.candidateId, id));
async function signIn() {
  const who = (await authenticate(ENV_EMAIL, ENV_PASSWORD))!;
  await startSession(who.email, who.userId);
  return { email: who.email, userId: who.userId ?? null };
}
function hold() {
  let release = () => {};
  model.gate = new Promise<void>((resolve) => (release = resolve));
  return () => release();
}

describe("nothing is generated until a reviewer asks", () => {
  it("a finished interview has no assessment and made no model call", async () => {
    const { token } = await createInvite(db, { jobId: "assisted", name: "Bo Lim", email: "bo@example.com", ttlDays: 7 });
    const started = await consumeInvite(db, token, { state: initialState() });
    if (!started.ok) throw new Error("invite did not start");
    await finalize(db, started.candidate, "completed");
    expect(await row(started.candidate.id)).toMatchObject({ status: "completed", reportStatus: "none", reportAttempts: 0 });
    expect(await stored(started.candidate.id)).toHaveLength(0);
    expect(model.calls).toBe(0);
  });

  it("maintenance never retries or writes an assessment", async () => {
    const id = await finished("assisted", { reportStatus: "failed", reportError: "failed", reportRequestedAt: new Date(Date.now() - 60 * 60_000) });
    await runMaintenance(db);
    expect(await row(id)).toMatchObject({ reportStatus: "failed" });
    expect(model.calls).toBe(0);
  });
});

describe("the first request writes it once; later requests reuse it", () => {
  it("one model call on the first request, none on the second, from any reviewer", async () => {
    await signIn();
    const id = await finished();
    expect(await requestAssessment(id)).toEqual({ state: "ready" });
    expect(model.calls).toBe(1);
    const [first] = await stored(id);
    expect(first!.source).toBe("claude:test");
    expect(await requestAssessment(id)).toEqual({ state: "ready" });
    expect(await ensureReport(db, id, { actor: "other@example.com" })).toBe("ready");
    expect(model.calls).toBe(1);
    const [again] = await stored(id);
    expect(again!.createdAt.getTime()).toBe(first!.createdAt.getTime());
    expect(await row(id)).toMatchObject({ reportStatus: "ready", reportAttempts: 1 });
  });

  it("two requests at once make one model call: one run writes it, the other waits for it", async () => {
    const id = await finished();
    const release = hold();
    const runs = [ensureReport(db, id, { actor: "a@example.com" }), ensureReport(db, id, { actor: "b@example.com" })];
    await vi.waitFor(() => expect(model.calls).toBe(1));
    release();
    expect((await Promise.all(runs)).sort()).toEqual(["pending", "ready"]);
    expect(model.calls).toBe(1);
    expect(await stored(id)).toHaveLength(1);
    // The one that waited asks again and gets the stored one.
    expect(await ensureReport(db, id, { actor: "b@example.com" })).toBe("ready");
    expect(model.calls).toBe(1);
  });

  it("asking for it does not count as seeing it: no AI view is recorded", async () => {
    await signIn();
    const id = await finished();
    expect(await requestAssessment(id)).toEqual({ state: "ready" });
    expect(await db.select().from(aiViews).where(eq(aiViews.candidateId, id))).toHaveLength(0);
  });

  it("Regenerate replaces it with one new call", async () => {
    await signIn();
    const id = await finished();
    await requestAssessment(id);
    const [first] = await stored(id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await requestAssessment(id, true)).toEqual({ state: "ready" });
    expect(model.calls).toBe(2);
    const [second] = await stored(id);
    expect(second!.createdAt.getTime()).toBeGreaterThan(first!.createdAt.getTime());
  });
});

describe("pending, failure and retry", () => {
  it("a failure is stored with its reason in words, and the next request tries again", async () => {
    await signIn();
    const id = await finished();
    model.fail = "rate_limited";
    expect(await requestAssessment(id)).toEqual({ state: "failed", error: REPORT_ERRORS.rate_limited });
    expect(await row(id)).toMatchObject({ reportStatus: "failed", reportError: "rate_limited" });
    expect(await stored(id)).toHaveLength(0);
    model.fail = null;
    expect(await requestAssessment(id)).toEqual({ state: "ready" });
    expect(model.calls).toBe(2);
  });

  it("a failed Regenerate keeps the last assessment", async () => {
    await signIn();
    const id = await finished();
    await requestAssessment(id);
    const [before] = await stored(id);
    model.fail = "failed";
    expect(await requestAssessment(id, true)).toMatchObject({ state: "failed" });
    const [after] = await stored(id);
    expect(after!.createdAt.getTime()).toBe(before!.createdAt.getTime());
  });

  it("a claim older than REPORT_CLAIM_MS is taken over, and the run that held it cannot write over the new one", async () => {
    const id = await finished();
    const release = hold();
    const t0 = new Date();
    const old = ensureReport(db, id, { actor: "old@example.com", now: t0 });
    await vi.waitFor(() => expect(model.calls).toBe(1));
    expect(await ensureReport(db, id, { actor: "early@example.com", now: new Date(t0.getTime() + 60_000) })).toBe("pending");
    model.gate = null;
    expect(await ensureReport(db, id, { actor: "new@example.com", now: new Date(t0.getTime() + REPORT_CLAIM_MS + 1_000) })).toBe("ready");
    const [taken] = await stored(id);
    release();
    expect(await old).toBe("gone");
    const [kept] = await stored(id);
    expect(kept!.createdAt.getTime()).toBe(taken!.createdAt.getTime());
    expect(await row(id)).toMatchObject({ reportStatus: "ready" });
  });

  it("nothing is written for an interview erased while the model was working", async () => {
    const id = await finished();
    const release = hold();
    const run = ensureReport(db, id, { actor: "a@example.com" });
    await vi.waitFor(() => expect(model.calls).toBe(1));
    await db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, id));
    release();
    expect(await run).toBe("gone");
    expect(await stored(id)).toHaveLength(0);
  });
});

describe("the visibility rules decide who may ask", () => {
  it("Rate first: refused until the reviewer has scored every competency, then written", async () => {
    const me = await signIn();
    const id = await finished("rate-first");
    expect(await requestAssessment(id)).toEqual({ state: "refused", error: expect.stringMatching(/Score every competency first/) });
    for (const competencyId of model.ids) await saveRating(db, { candidate: await row(id), competencyId, score: 3, rater: me, role: "first" });
    expect(await requestAssessment(id)).toEqual({ state: "ready" });
    expect(model.calls).toBe(1);
  });

  it("a blind second rater is refused, even in an assisted job", async () => {
    await signIn();
    const id = await finished("assisted", { secondRating: "requested", secondRatingDraw: 0.01 });
    for (const competencyId of model.ids) await saveRating(db, { candidate: await row(id), competencyId, score: 4, rater: { email: "first@example.com" }, role: "first" });
    expect(await requestAssessment(id)).toEqual({ state: "refused", error: expect.stringMatching(/blind second rating/) });
    expect(model.calls).toBe(0);
  });

  it("an unfinished interview is refused without a model call", async () => {
    await signIn();
    const { candidate } = await createInvite(db, { jobId: "assisted", name: "Cy Ng", email: "cy@example.com", ttlDays: 7 });
    expect(await requestAssessment(candidate.id)).toMatchObject({ state: "refused" });
    expect(model.calls).toBe(0);
  });

  it("a signed-out caller is sent to the login page", async () => {
    await expect(requestAssessment("whatever")).rejects.toThrow("REDIRECT:/login");
  });
});
