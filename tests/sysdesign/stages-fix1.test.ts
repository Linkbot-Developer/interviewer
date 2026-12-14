// b2 fix round 1 (panel: appsec B1, privacy B1 + M3, critic M2, code-reviewer m3).
// B1: comparison(), the jobs CSV and the compare loader never show a blind second rater later-stage decisions, notes, the
//     Application id or the existence of later stages. M3/M2: the candidate copy of a multi-stage application carries every
//     stage's full per-session data (cancelled sessions included) under the same blindness.
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

let db: Db;
const viewerNow = vi.hoisted(() => ({ email: "first@example.com" }));
vi.mock("@/lib/db", async (orig) => ({ ...(await orig<typeof import("@/lib/db")>()), getDb: async () => db }));
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), getRecruiter: async () => ({ email: viewerNow.email, userId: null, role: "recruiter" }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }), headers: async () => new Headers() }));

import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, ratings, reports, turns, type Candidate, type Job } from "@/lib/db/schema";
import { allCompetencies, type Guide } from "@/lib/guide/schema";
import { templateGuide } from "@/lib/guide/mock";
import { comparison } from "@/lib/comparison";
import { guideForStage } from "@/lib/stages/guide";
import { stagePresets } from "@/lib/stages/presets";

const { GET: jobCsv } = await import("@/app/api/jobs/[id]/export/route");
const { GET: candidateExport } = await import("@/app/api/candidates/[id]/export/route");

const jobBase = { title: "Fix Role", description: "APIs.", seniority: "Senior", lengthMinutes: 45 };
const guide: Guide = templateGuide(jobBase);
const plan = stagePresets(guide).find((p) => p.id === "three")!.stages;
const comps = (i: number) => allCompetencies(guideForStage(guide, plan[i]!)).map((c) => c.id);

const FIRST = "first@example.com";
const V = {
  first: { email: FIRST, userId: null },
  blind: { email: "blind@example.com", userId: null },
  other: { email: "other@example.com", userId: null },
  admin: { email: "boss@example.com", userId: null },
};
const NOTE = (i: number) => `CANARY-NOTE-STAGE-${i + 1}`;
const APP = "app-fix-1";

let job: Job;
let s: Candidate[];
let cancelled: Candidate;

async function insert(id: string, stageIndex: number, over: Partial<typeof candidates.$inferInsert> = {}) {
  await db.insert(candidates).values({ id, jobId: "jobf", name: "Pat Lee", email: "pat-fix@example.com", tokenHash: `h-${id}`, tokenExpiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(Date.now() + stageIndex), applicationId: APP, stageIndex, stageId: plan[stageIndex]!.id, ...over });
  return (await db.select().from(candidates).where(eq(candidates.id, id)))[0] as Candidate;
}
const rate = (c: Candidate, competencyId: string, raterEmail: string, role: "first" | "second") =>
  db.insert(ratings).values({ id: `r-${c.id}-${competencyId}-${role}-${raterEmail}`, candidateId: c.id, jobId: c.jobId, competencyId, score: 4, raterEmail, role, createdAt: new Date() });

beforeAll(async () => {
  process.env.SESSION_SECRET = "stages-fix1-test-secret-0123456789abcdef";
  db = await openDb(":memory:");
  const now = new Date();
  await db.insert(jobs).values({ id: "jobf", ...jobBase, language: "en-US", status: "published", guide, stageMode: "gated", stages: plan, createdAt: now, updatedAt: now });
  job = (await db.select().from(jobs).where(eq(jobs.id, "jobf")))[0]!;
  // The recruiter asked stage 1 to be probed again on a canary pick; it must reach a viewer who may see stage 1, never a stub.
  await db.insert(applications).values({ id: APP, jobId: "jobf", mode: "gated", stages: plan.map((st, i) => (i === 0 ? { ...st, gaps: ["CANARY-GAP-PICK"] } : st)), status: "active", createdAt: now });
  // Stage 2 (index 1) is drawn for a blind second rating. Every stage is completed, decided and has a note.
  s = [];
  for (const i of [0, 1, 2]) {
    s.push(await insert(`f-${i}`, i, { status: "completed", completedAt: new Date(), decision: i === 2 ? "reject" : "proceed", decisionBy: FIRST, decisionAt: new Date(), note: NOTE(i), consentAt: new Date(`2026-02-0${i + 1}T10:00:00Z`), noticeVersion: `NOTICE-STAGE-${i + 1}`, ...(i === 1 ? { secondRating: "requested" as const, secondRatingDraw: 0.01 } : {}) }));
    for (const id of comps(i)) await rate(s[i]!, id, FIRST, "first");
    await db.insert(turns).values({ candidateId: s[i]!.id, seq: 1, roundId: guide.rounds[0]!.id, role: "candidate", text: `WORDS-STAGE-${i + 1}`, tMs: 0 });
    await db.insert(reports).values({ candidateId: s[i]!.id, source: "claude", createdAt: new Date(), report: { summary: `REPORT-STAGE-${i + 1}`, strengths: [], gaps: [], band: "strong", weightedScore: 4, coverage: 1, competencies: comps(i).map((id) => ({ competencyId: id, score: 4, rationale: `RATIONALE-STAGE-${i + 1}`, evidence: [{ quote: `QUOTE-STAGE-${i + 1}`, verified: true, turnSeq: 1 }] })) } as never });
  }
  // A stage-1 session that was started and then cancelled (replaced): it still holds a transcript.
  cancelled = await insert("f-cancelled", 0, { status: "started", startedAt: new Date(), cancelledAt: new Date(), note: "CANARY-CANCELLED-NOTE" });
  await db.insert(turns).values({ candidateId: cancelled.id, seq: 1, roundId: guide.rounds[0]!.id, role: "candidate", text: "CANCELLED-WORDS", tMs: 0 });
});

const dump = (x: unknown) => JSON.stringify(x);
const LATER = /CANARY-NOTE-STAGE-3|WORDS-STAGE-3|REPORT-STAGE-3|"reject"/;

describe("B1: comparison() applies stage blindness itself", () => {
  const stageRows = async (viewer: (typeof V)[keyof typeof V] | undefined, i: number) => (await comparison(db, job, viewer, { stageIndex: i })).rows;

  it("the blind second rater of stage 2 gets no stage 1 or stage 3 row, and no decision, note or application id on stage 2", async () => {
    for (const v of [V.blind, V.other, V.admin]) {
      expect(await stageRows(v, 0), v.email).toEqual([]);
      expect(await stageRows(v, 2), v.email).toEqual([]);
      const mine = await stageRows(v, 1);
      expect(mine, v.email).toHaveLength(1);
      expect(mine[0]!.candidate).toMatchObject({ decision: null, decisionBy: null, decisionAt: null, note: null, applicationId: null });
      expect(mine[0]!.report, v.email).toBeNull();
      expect(mine[0]!.cells.every((c) => c.ai === null && c.reviewer === null)).toBe(true);
      const all = dump([await stageRows(v, 0), mine, await stageRows(v, 2)]);
      expect(all).not.toMatch(/CANARY|first@example|"reject"|"proceed"|app-fix-1/i);
    }
  });

  it("a first rater who rated every stage sees all three stages with decisions and notes", async () => {
    for (const i of [0, 1, 2]) {
      const rows = await stageRows(V.first, i);
      expect(rows, `stage ${i + 1}`).toHaveLength(1);
      expect(rows[0]!.candidate.note).toBe(NOTE(i));
      expect(rows[0]!.candidate.applicationId).toBe(APP);
    }
  });

  it("a rater who has rated stages 1 and 2 but not stage 3 is held back from those two (rule 2), and keeps stage 3", async () => {
    await db.delete(ratings).where(eq(ratings.candidateId, "f-2"));
    expect(await stageRows(V.first, 0)).toEqual([]);
    expect(await stageRows(V.first, 1)).toEqual([]);
    expect(await stageRows(V.first, 2)).toHaveLength(1);
    for (const id of comps(2)) await rate(s[2]!, id, FIRST, "first");
  });

  it("a caller with no viewer gets the blind rules for a drawn stage, and never the application id of a blind application", async () => {
    const rows = await stageRows(undefined, 1);
    expect(rows[0]!.candidate).toMatchObject({ decision: null, note: null, applicationId: null });
    expect(dump(await stageRows(undefined, 2))).not.toMatch(LATER); // nothing after the blind stage
  });

  it("a combined job's comparison is untouched", async () => {
    const now = new Date();
    await db.insert(jobs).values({ id: "jobcomb", ...jobBase, title: "Combined", language: "en-US", status: "published", guide, createdAt: now, updatedAt: now });
    await db.insert(candidates).values({ id: "comb-1", jobId: "jobcomb", name: "Zed", email: "zed@example.com", tokenHash: "h-comb", tokenExpiresAt: new Date(Date.now() + 86_400_000), createdAt: now, status: "completed", completedAt: now, decision: "proceed", decisionBy: FIRST, note: "PLAIN-NOTE" });
    const [cj] = await db.select().from(jobs).where(eq(jobs.id, "jobcomb"));
    const { rows } = await comparison(db, cj!, V.blind);
    expect(rows[0]!.candidate).toMatchObject({ decision: "proceed", note: "PLAIN-NOTE" });
  });
});

describe("B1: the jobs CSV, as each viewer", () => {
  const csvAs = async (email: string) => {
    viewerNow.email = email;
    const res = await jobCsv(new Request("http://x"), { params: Promise.resolve({ id: "jobf" }) });
    return (await res.text()).replace(/^﻿/, "");
  };
  it("the blind rater, another recruiter and the admin get no canary, no decision, no application id, no other stage's row", async () => {
    for (const v of [V.blind, V.other, V.admin]) {
      const csv = await csvAs(v.email);
      expect(csv, v.email).not.toMatch(/CANARY|first@example|reject|proceed|app-fix-1|REPORT-STAGE/i);
      expect(csv, v.email).not.toMatch(/,[13]: /); // no stage 1 or stage 3 row
    }
  });
  it("the first rater's CSV has the stage rows with notes and the application id", async () => {
    const csv = await csvAs(FIRST);
    expect(csv).toContain(NOTE(0));
    expect(csv).toContain(NOTE(2));
    expect(csv).toContain(APP);
  });
});

describe("M3/M2: the candidate copy of a multi-stage application", () => {
  const copyAs = async (email: string, id: string) => {
    viewerNow.email = email;
    const res = await candidateExport(new Request("http://x"), { params: Promise.resolve({ id }) });
    return JSON.parse(await res.text()) as { application?: { stages: Record<string, any>[]; status: string | null } } & Record<string, any>;
  };

  it("carries each other stage's assessment, transcript, note, ratings, signals and activity, for a viewer who may see them", async () => {
    const p = await copyAs(FIRST, "f-2");
    const one = p.application!.stages.find((x) => x.stage === 1 && !x.cancelled)!;
    expect(one.interview).toMatchObject({ noticeVersion: "NOTICE-STAGE-1", consentAt: "2026-02-01T10:00:00.000Z" });
    expect(one.transcript[0].text).toBe("WORDS-STAGE-1");
    expect(one.aiAssessment.summary).toBe("REPORT-STAGE-1");
    expect(one.humanReview.note).toBe(NOTE(0));
    expect(one.humanReview.decision).toBe("proceed");
    expect(one.humanReview.allRatings.length).toBe(comps(0).length);
    expect(one).toHaveProperty("sessionSignals");
    expect(one).toHaveProperty("activity");
    expect(one.recruiterGapPicks).toEqual(["CANARY-GAP-PICK"]);
  });

  it("includes a started-then-cancelled stage that still holds data, flagged cancelled", async () => {
    const p = await copyAs(FIRST, "f-2");
    const gone = p.application!.stages.find((x) => x.cancelled === true)!;
    expect(gone).toBeTruthy();
    expect(gone.stage).toBe(1);
    expect(gone.transcript[0].text).toBe("CANCELLED-WORDS");
    expect(gone.humanReview.note).toBe("CANARY-CANCELLED-NOTE");
  });

  it("a blind second rater of stage 2: stage 1 (and its cancelled twin) are stubs, stage 3 is absent, nothing of any decision, note or rater leaks", async () => {
    const p = await copyAs(V.blind.email, "f-1");
    expect(p.application!.status).toBeNull();
    const stages = p.application!.stages;
    expect(stages.map((x) => x.stage).sort()).toEqual([1, 1, 2]);
    for (const st of stages.filter((x) => x.stage === 1)) {
      expect(st).toHaveProperty("withheld");
      // A stub is exactly these keys: nothing recruiter-written, no gap picks, no cancelled flag.
      expect(Object.keys(st).sort()).toEqual(["current", "kind", "stage", "title", "withheld"]);
    }
    expect(dump(p)).not.toContain("CANARY-GAP-PICK");
    const text = dump(p);
    expect(text).not.toMatch(/CANARY-NOTE-STAGE-1|CANARY-NOTE-STAGE-3|CANARY-CANCELLED|CANCELLED-WORDS|WORDS-STAGE-1|WORDS-STAGE-3|REPORT-STAGE-1|REPORT-STAGE-3|first@example|"reject"/);
    expect(stages.find((x) => x.stage === 2)!.current).toBe(true);
    expect(p.humanReview.decision).toBeNull();
    expect(p.humanReview.note).toBeNull();
  });

  it("a combined or legacy session's copy has no application part", async () => {
    const p = await copyAs(FIRST, "comb-1");
    expect(p.application).toBeUndefined();
  });
});
