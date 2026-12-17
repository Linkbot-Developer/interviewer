// b2 round 2: one row per person. A 3-stage application is three sessions and ONE person in every count, queue, cluster,
// pseudonym and export; combined and legacy sessions are counted exactly as before.
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

let db: Db;
vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => db }));
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), getRecruiter: async () => ({ email: "first@example.com", userId: null, role: "admin" }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }), headers: async () => new Headers() }));

import { applicationPseudonym, candidatePseudonym } from "@/lib/audit";
import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, ratings, turns, type Candidate } from "@/lib/db/schema";
import { allCompetencies, type Guide } from "@/lib/guide/schema";
import { templateGuide } from "@/lib/guide/mock";
import { collectPairs } from "@/lib/review/agreement-report";
import { secondRatingQueue } from "@/lib/review/queue";
import { stagesPacket } from "@/lib/stages/export";
import { guideForStage, sessionGuide } from "@/lib/stages/guide";
import { stagePresets } from "@/lib/stages/presets";
import { loadImportWaiting, loadJobCounts, loadJobPeople, loadStageReview } from "@/lib/stages/rollup";

const { GET: jobCsv } = await import("@/app/api/jobs/[id]/export/route");

const jobBase = { title: "Backend Engineer", description: "APIs.", seniority: "Senior", lengthMinutes: 45 };
const guide: Guide = templateGuide(jobBase);
const plan = stagePresets(guide).find((p) => p.id === "three")!.stages;
const comps = (i: number) => allCompetencies(guideForStage(guide, plan[i]!)).map((c) => c.id);
const first = { email: "first@example.com", userId: null };
const blind = { email: "blind@example.com", userId: null };

async function addJob(id: string, staged: boolean) {
  const now = new Date();
  await db.insert(jobs).values({ id, ...jobBase, title: id, language: "en-US", status: "published", guide, ...(staged ? { stageMode: "gated" as const, stages: plan } : {}), createdAt: now, updatedAt: now });
}
beforeAll(async () => {
  process.env.SESSION_SECRET = "stages-round2-test-secret-0123456789abcd";
  db = await openDb(":memory:");
  await addJob("job3", true);
  await addJob("jobc", false);
});

let n = 0;
type Over = Partial<typeof candidates.$inferInsert>;
async function session(jobId: string, appId: string | null, stageIndex: number, over: Over = {}) {
  n += 1;
  const id = `s-${n}`;
  await db.insert(candidates).values({ id, jobId, name: "Pat Lee", email: `pat-${appId ?? id}@example.com`, tokenHash: `h-${n}`, tokenExpiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(Date.now() + n), applicationId: appId, stageIndex, stageId: appId && appId.startsWith("a-g") ? plan[stageIndex]!.id : null, ...over });
  return (await db.select().from(candidates).where(eq(candidates.id, id)))[0] as Candidate;
}
/** A gated (multi-stage) application, or a combined one. Ids of gated ones start "a-g" so `session` gives them their stage id. */
async function app(jobId: string, mode: "combined" | "gated" = "gated", status: "active" | "rejected" = "active") {
  n += 1;
  const id = `${mode === "gated" ? "a-g" : "a-c"}${n}`;
  await db.insert(applications).values({ id, jobId, mode, stages: mode === "combined" ? null : plan, status, createdAt: new Date() });
  return id;
}
const rate = (c: Candidate, competencyId: string, raterEmail: string, role: "first" | "second", score: number, at = Date.now()) =>
  db.insert(ratings).values({ id: `r-${c.id}-${competencyId}-${role}-${raterEmail}-${at}`, candidateId: c.id, jobId: c.jobId, competencyId, score, raterEmail, role, createdAt: new Date(at) });
const done = { status: "completed" as const, completedAt: new Date() };

describe("counts: distinct applications", () => {
  it("three stage sessions are one invited person; completed only when the last stage is completed", async () => {
    const a = await app("job3");
    await session("job3", a, 0, done);
    await session("job3", a, 1, done);
    const last = await session("job3", a, 2, { status: "invited" });
    expect((await loadJobCounts(db)).get("job3")).toEqual({ invited: 1, completed: 0 });
    await db.update(candidates).set({ status: "completed", completedAt: new Date() }).where(eq(candidates.id, last.id));
    expect((await loadJobCounts(db)).get("job3")).toEqual({ invited: 1, completed: 1 });
  });

  it("a replaced (cancelled) last-stage session does not make the person complete", async () => {
    const a = await app("job3");
    await session("job3", a, 0, done);
    await session("job3", a, 2, { ...done, cancelledAt: new Date() });
    expect((await loadJobCounts(db)).get("job3")).toEqual({ invited: 2, completed: 1 });
  });

  it("combined and legacy sessions count one each, as the dashboard did", async () => {
    const a = await app("jobc", "combined");
    await session("jobc", a, 0, done);
    await session("jobc", null, 0, done);
    await session("jobc", null, 0, { status: "invited" });
    expect((await loadJobCounts(db)).get("jobc")).toEqual({ invited: 3, completed: 2 });
  });

  it("erased rows are not counted", async () => {
    const a = await app("jobc", "combined");
    await session("jobc", a, 0, { ...done, deletedAt: new Date() });
    expect((await loadJobCounts(db)).get("jobc")).toEqual({ invited: 3, completed: 2 });
  });
});

describe("the job's people: one strip per application", () => {
  it("a 3-stage application is one staged row with three stages; plain sessions list apart", async () => {
    await addJob("jobp", true);
    const a = await app("jobp");
    const s0 = await session("jobp", a, 0, done);
    await session("jobp", a, 1, { status: "invited" });
    await session("jobp", a, 2, { status: "invited" });
    const legacy = await session("jobp", null, 0, done);
    const people = await loadJobPeople(db, "jobp", first);
    expect(people.staged).toHaveLength(1);
    expect(people.staged[0]!.applicationId).toBe(a);
    expect(people.staged[0]!.stages).toHaveLength(3);
    expect(people.plain).toEqual([legacy.id]);
    expect(people.plain).not.toContain(s0.id);
    expect(people.staged.length + people.plain.length).toBe(2);
  });
});

describe("second-rating queue: stage label, no total", () => {
  it("a stage session carries its stage number and title; a plain one has none", async () => {
    const a = await app("job3");
    const s1 = await session("job3", a, 1, { ...done, secondRating: "requested", secondRatingDraw: 0.01 });
    const legacy = await session("job3", null, 0, { ...done, secondRating: "requested", secondRatingDraw: 0.01 });
    const q = await secondRatingQueue(db, blind);
    const mine = q.filter((x) => x.candidateId === s1.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.stage).toEqual({ n: 2, title: plan[1]!.title });
    expect(Object.keys(mine[0]!.stage!).sort()).toEqual(["n", "title"]); // never how many stages there are
    const plain = q.find((x) => x.candidateId === legacy.id)!;
    expect("stage" in plain).toBe(false); // a plain item keeps exactly its old keys
  });
});

describe("import-waiting uses the derived state", () => {
  const meeting = (): Over => ({ kind: "meeting", meetingProvider: "zoom", consentAt: new Date(Date.now() - 1000), status: "invited" });
  it("lists a waiting meeting session with its stage label, and drops one whose application was rejected", async () => {
    const a = await session("job3", await app("job3"), 0, meeting());
    const b = await session("job3", await app("job3", "gated", "rejected"), 0, meeting());
    const plain = await session("jobc", null, 0, meeting());
    const items = await loadImportWaiting(db);
    const ids = items.map((i) => i.candidateId);
    expect(ids).toContain(a.id);
    expect(ids).not.toContain(b.id);
    expect(items.find((i) => i.candidateId === a.id)!.stage).toEqual({ n: 1, title: plan[0]!.title });
    expect(items.find((i) => i.candidateId === plain.id)!.stage).toBeNull();
  });

  it("a replaced (cancelled) session and an imported one are not waiting", async () => {
    const a = await app("job3");
    const x = await session("job3", a, 0, { ...meeting(), cancelledAt: new Date() });
    const y = await session("job3", a, 0, { ...meeting(), transcriptImportedAt: new Date() });
    const ids = (await loadImportWaiting(db)).map((i) => i.candidateId);
    expect(ids).not.toContain(x.id);
    expect(ids).not.toContain(y.id);
  });
});

describe("agreement report clusters by application", () => {
  it("every pair of a 3-stage application belongs to ONE cluster (the application), never to a session", async () => {
    await addJob("jobagree", true);
    const a = await app("jobagree");
    const sessions = [await session("jobagree", a, 0, done), await session("jobagree", a, 1, done), await session("jobagree", a, 2, done)];
    const t = Date.now();
    for (const [i, s] of sessions.entries()) {
      for (const id of comps(i)) {
        await rate(s, id, first.email, "first", 4, t + i);
        await rate(s, id, blind.email, "second", 3, t + i + 1);
      }
    }
    const { rows } = await collectPairs(db, { liveAt: new Date(0) });
    const ids = new Set(sessions.map((s) => s.id));
    const ofThem = rows.filter((r) => r.candidate === a || ids.has(r.candidate));
    expect(ofThem.length).toBe(comps(0).length + comps(1).length + comps(2).length);
    expect(new Set(ofThem.map((r) => r.candidate))).toEqual(new Set([a]));
  });

  it("a competency repeated in two stages counts once for that person (the earliest stage's pair)", async () => {
    await addJob("jobdup", true);
    const a = await app("jobdup");
    const s0 = await session("jobdup", a, 0, done);
    const s1 = await session("jobdup", a, 1, done);
    const shared = comps(0)[0]!;
    const t = Date.now();
    await rate(s1, shared, first.email, "first", 1, t);
    await rate(s0, shared, first.email, "first", 5, t + 5);
    const { rows } = await collectPairs(db, { liveAt: new Date(0) });
    const own = rows.filter((r) => r.candidate === a && r.competencyId === shared);
    expect(own).toHaveLength(1);
    expect(own[0]!.first).toBe(5);
  });

  it("a plain session, and a combined application's session, stay their own cluster", async () => {
    const legacy = await session("jobc", null, 0, done);
    const combined = await session("jobc", await app("jobc", "combined"), 0, done);
    await rate(legacy, comps(0)[0]!, first.email, "first", 4);
    await rate(combined, comps(0)[0]!, first.email, "first", 4);
    const { rows } = await collectPairs(db, { liveAt: new Date(0) });
    expect(rows.some((r) => r.candidate === legacy.id)).toBe(true);
    expect(rows.some((r) => r.candidate === combined.id)).toBe(true);
  });
});

describe("audit pseudonym by application", () => {
  it("every stage session of a person shares one pseudonym; without an application it is the candidate's, unchanged", () => {
    const a = candidatePseudonym("s-a", "app-1");
    expect(candidatePseudonym("s-b", "app-1")).toBe(a);
    expect(applicationPseudonym("app-1")).toBe(a);
    expect(candidatePseudonym("s-a", "app-2")).not.toBe(a);
    expect(candidatePseudonym("s-a")).toBe(candidatePseudonym("s-a", null));
    expect(candidatePseudonym("s-a")).not.toBe(a);
    expect(a).toMatch(/^erased_[\w-]{22}$/);
    expect(a).not.toContain("app-1");
  });
});

describe("the candidate page's stage facts", () => {
  const said = (ids: string[]) => ids.map((roundId) => ({ role: "candidate", roundId }));
  it("a stage session gets its own competencies, rounds and rounds-covered; a plain one gets the job's, as before", async () => {
    const s1 = await session("job3", await app("job3"), 1, done);
    const own = guideForStage(guide, plan[1]!).rounds.map((r) => r.id);
    const outside = guide.rounds.filter((r) => !own.includes(r.id)).map((r) => r.id);
    const f = await loadStageReview(db, { guide }, s1, said([...own, ...outside]));
    expect(f.competencies.map((c) => c.id)).toEqual(comps(1));
    expect(f.roundCount).toBe(own.length);
    expect(f.roundsCovered).toBe(own.length);
    expect(f.stage).toMatchObject({ n: 2, m: 3 });
    const legacy = await session("job3", null, 0, done);
    const p = await loadStageReview(db, { guide }, legacy, said(guide.rounds.map((r) => r.id)));
    expect(p.guide).toBe(guide);
    expect(p.roundCount).toBe(guide.rounds.length);
    expect(p.roundsCovered).toBe(guide.rounds.length);
    expect(p.stage).toBeNull();
    expect(p.competencies).toEqual(allCompetencies(guide));
  });
});

describe("export by application", () => {
  type Entry = Record<string, unknown>;
  it("lists every stage with its own consent and notice version, under the viewer's blindness", async () => {
    const a = await app("job3");
    const s0 = await session("job3", a, 0, { ...done, consentAt: new Date("2026-01-01T10:00:00Z"), noticeVersion: "v1#stages.1", decision: "proceed", decisionBy: first.email, secondRating: "requested", secondRatingDraw: 0.01 });
    const s1 = await session("job3", a, 1, { ...done, consentAt: new Date("2026-01-08T10:00:00Z"), noticeVersion: "v1#stages.1", mode: "voice" });
    await session("job3", a, 2, { status: "invited" });
    await db.insert(turns).values({ candidateId: s1.id, seq: 1, roundId: guide.rounds[0]!.id, role: "candidate", text: "STAGE-TWO-WORDS", tMs: 0 });
    await rate(s0, comps(0)[0]!, first.email, "first", 4);

    // The first rater (who has rated stage 1) sees stage 1, and stage 2's consent and notice; stage 3 waits behind their unrated stage 2.
    const asFirst = (await stagesPacket(db, s0, first))!.application.stages as Entry[];
    expect(asFirst.map((s) => s.stage)).toEqual([1, 2, 3]);
    expect(asFirst[0]).toMatchObject({ interview: { noticeVersion: "v1#stages.1", consentAt: "2026-01-01T10:00:00.000Z" }, current: true });
    expect(asFirst[1]).toMatchObject({ interview: { noticeVersion: "v1#stages.1", consentAt: "2026-01-08T10:00:00.000Z" }, current: false });
    expect(JSON.stringify(asFirst[1])).toContain("STAGE-TWO-WORDS");
    expect(asFirst[2]).toHaveProperty("withheld");

    // The blind second rater of stage 1: only stage 1 exists for them, without decision or decider, and no application status.
    const asBlind = (await stagesPacket(db, s0, blind))!;
    expect(asBlind.application.status).toBeNull();
    const blindStages = asBlind.application.stages as Entry[];
    expect(blindStages).toHaveLength(1);
    expect(blindStages[0]).toMatchObject({ stage: 1, current: true });
    expect(blindStages[0]).not.toHaveProperty("humanReview"); // the current stage's sections are the file's top level
    const text = JSON.stringify(asBlind);
    expect(text).not.toContain("STAGE-TWO-WORDS");
    expect(text).not.toContain(first.email);
  });

  it("carries the recruiter's gap picks of each stage", async () => {
    const a = await app("job3");
    await db.update(applications).set({ stages: plan.map((s, i) => (i === 1 ? { ...s, gaps: [comps(1)[0]!] } : s)) }).where(eq(applications.id, a));
    const s0 = await session("job3", a, 0, done);
    await session("job3", a, 1, { status: "invited" });
    await session("job3", a, 2, { status: "invited" });
    await rate(s0, comps(0)[0]!, first.email, "first", 4); // rated, so nothing is held back from this viewer
    const stages = (await stagesPacket(db, s0, first))!.application.stages as { recruiterGapPicks?: string[] }[];
    expect(stages[1]!.recruiterGapPicks).toEqual([comps(1)[0]]);
    expect(stages[0]!.recruiterGapPicks).toEqual([]);
  });

  it("is absent for a combined or legacy session", async () => {
    expect(await stagesPacket(db, await session("jobc", await app("jobc", "combined"), 0, done), first)).toBeNull();
    expect(await stagesPacket(db, await session("jobc", null, 0, done), first)).toBeNull();
  });
});

describe("jobs CSV", () => {
  const header = async (id: string) => {
    const res = await jobCsv(new Request("http://x"), { params: Promise.resolve({ id }) });
    return (await res.text()).replace(/^﻿/, "").split(/\r?\n/).find((l) => l.startsWith("Candidate,"))!;
  };
  it("a multi-stage job has Application and Stage columns", async () => {
    expect(await header("job3")).toMatch(/^Candidate,Email,Application,Stage,Completed at,/);
  });
  it("a combined job's header has neither", async () => {
    const h = await header("jobc");
    expect(h).not.toContain("Application");
    expect(h).toMatch(/^Candidate,Email,Completed at,Reviewer decision/);
  });
});

describe("consumers ask for the session's own stage", () => {
  const src = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");
  it("rating actions check competencies against the session's guide, and the invitation says the stage's length", () => {
    expect(src("src/app/dashboard/review/actions.ts")).toContain("loadSessionGuide(db, job, row)");
    const a = src("src/app/dashboard/actions.ts");
    expect(a).toContain("loadSessionGuide(db, job, row)");
    // A renewed link's invitation (actions) and the link's own calendar event (interview-event) both say the stage's length.
    expect(a).toContain("loadSessionJob(db, job, row)");
    expect(src("src/lib/interview-event.ts")).toContain("loadSessionJob(db, job, c)");
  });
});

describe("limitation: a round repeated across stages in a custom plan", () => {
  it("stays in the later stage's guide, so the system asks its core questions again (the model is told it was covered)", () => {
    const repeated = plan[0]!.roundIds[0]!;
    const custom = [plan[0]!, { ...plan[1]!, roundIds: [...plan[1]!.roundIds, repeated] }];
    const app = { mode: "gated" as const, stages: custom };
    const g1 = sessionGuide({ guide }, { stageId: custom[0]!.id, stageIndex: 0 }, app);
    const g2 = sessionGuide({ guide }, { stageId: custom[1]!.id, stageIndex: 1 }, app);
    expect(g1.rounds.some((r) => r.id === repeated)).toBe(true);
    expect(g2.rounds.some((r) => r.id === repeated)).toBe(true);
  });
});
