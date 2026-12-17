// A stage session's review page, export packet and CSV show its own stage; combined and legacy sessions stay as before.
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => (await import("./stages-round2-fixture")).db }));
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), getRecruiter: async () => ({ email: "first@example.com", userId: null, role: "admin" }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }), headers: async () => new Headers() }));

import { applications, turns } from "@/lib/db/schema";
import { allCompetencies } from "@/lib/guide/schema";
import { stagesPacket } from "@/lib/stages/export";
import { guideForStage, sessionGuide } from "@/lib/stages/guide";
import { loadStageReview } from "@/lib/stages/rollup";
import { app, blind, comps, db, done, first, guide, openRound2Db, plan, rate, session } from "./stages-round2-fixture";

const { GET: jobCsv } = await import("@/app/api/jobs/[id]/export/route");

beforeAll(openRound2Db);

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

    const asFirst = (await stagesPacket(db, s0, first))!.application.stages as Entry[];
    expect(asFirst.map((s) => s.stage)).toEqual([1, 2, 3]);
    expect(asFirst[0]).toMatchObject({ interview: { noticeVersion: "v1#stages.1", consentAt: "2026-01-01T10:00:00.000Z" }, current: true });
    expect(asFirst[1]).toMatchObject({ interview: { noticeVersion: "v1#stages.1", consentAt: "2026-01-08T10:00:00.000Z" }, current: false });
    expect(JSON.stringify(asFirst[1])).toContain("STAGE-TWO-WORDS");
    expect(asFirst[2]).toHaveProperty("withheld");

    const asBlind = (await stagesPacket(db, s0, blind))!;
    expect(asBlind.application.status).toBeNull();
    const blindStages = asBlind.application.stages as Entry[];
    expect(blindStages).toHaveLength(1);
    expect(blindStages[0]).toMatchObject({ stage: 1, current: true });
    expect(blindStages[0]).not.toHaveProperty("humanReview");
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
    await rate(s0, comps(0)[0]!, first.email, "first", 4);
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
