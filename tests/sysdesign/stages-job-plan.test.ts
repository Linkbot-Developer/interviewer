import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { planForNewJob, saveJobPlan } from "@/lib/stages/job-plan";
import { stagePresets } from "@/lib/stages/presets";

const t0 = new Date("2026-12-14T09:00:00Z");
const job = { title: "Finance Lead", description: "Billing and reconciliation across several entities.", seniority: "Senior", lengthMinutes: 45 };
const guide = templateGuide(job);
let db: Db;

beforeEach(async () => {
  db = await openDb(`file:${path.join(mkdtempSync(path.join(tmpdir(), "interviewer-jobplan-")), "t.db")}`);
  await db.insert(jobs).values({ id: "draft", ...job, language: "en-US", status: "draft", guide, createdAt: t0, updatedAt: t0 });
  await db.insert(jobs).values({ id: "pub", ...job, language: "en-US", status: "published", guide, createdAt: t0, updatedAt: t0 });
});
const row = async (id: string) => (await db.select().from(jobs).where(eq(jobs.id, id)))[0]!;
const two = () => stagePresets(guide).find((p) => p.id === "two")!.stages;

describe("planForNewJob (createJob form fields)", () => {
  it("defaults to combined with no plan", () => {
    expect(planForNewJob(guide, undefined, undefined)).toEqual({ stageMode: "combined", stages: null });
    expect(planForNewJob(guide, "combined", "three")).toEqual({ stageMode: "combined", stages: null });
  });
  it("applies the preset to the generated guide in scheduled and gated modes", () => {
    const r = planForNewJob(guide, "gated", "three");
    expect(r.stageMode).toBe("gated");
    expect(r.stages?.map((s) => s.title)).toEqual(["Screen", "Deep dive", "Final"]);
  });
  it("treats junk values as the safe default", () => {
    expect(planForNewJob(guide, "nonsense", "nope")).toEqual({ stageMode: "combined", stages: null });
    expect(planForNewJob(guide, "scheduled", "nope")).toEqual({ stageMode: "scheduled", stages: null });
  });
});

describe("saveJobPlan", () => {
  it("saves mode and a valid plan on a draft", async () => {
    expect(await saveJobPlan(db, "draft", "gated", two(), "r@example.com")).toEqual({ ok: true });
    const j = await row("draft");
    expect(j.stageMode).toBe("gated");
    expect(j.stages).toEqual(two());
  });
  it("refuses an invalid plan with a plain sentence", async () => {
    const bad = two();
    bad[0]!.title = "";
    const r = await saveJobPlan(db, "draft", "gated", bad, "r@example.com");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/title/);
    expect((await row("draft")).stageMode).toBe("combined");
  });
  it("refuses an unknown job", async () => {
    expect((await saveJobPlan(db, "ghost", "gated", null, "r@example.com")).ok).toBe(false);
  });
  it("on a published job allows a mode-only change and keeps the plan locked", async () => {
    expect(await saveJobPlan(db, "pub", "scheduled", null, "r@example.com")).toEqual({ ok: true });
    expect((await row("pub")).stageMode).toBe("scheduled");
    const r = await saveJobPlan(db, "pub", "scheduled", two(), "r@example.com");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/locked/i);
    expect((await row("pub")).stages).toBeNull();
  });
  it("on a published job re-sending the identical plan is accepted", async () => {
    await saveJobPlan(db, "draft", "gated", two(), "r@example.com");
    await db.update(jobs).set({ status: "published" }).where(eq(jobs.id, "draft"));
    expect((await saveJobPlan(db, "draft", "scheduled", two(), "r@example.com")).ok).toBe(true);
  });
  it("refuses an unknown mode", async () => {
    expect((await saveJobPlan(db, "draft", "weird" as never, null, "r@example.com")).ok).toBe(false);
  });
});
