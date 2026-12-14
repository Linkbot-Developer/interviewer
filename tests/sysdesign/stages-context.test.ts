import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, type Candidate } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { loadStageContext } from "@/lib/stages/api";
import { stagePresets } from "@/lib/stages/presets";
import type { StageDef, StageMode } from "@/lib/stages/types";

const H = 3_600_000;
const NOW = new Date("2026-12-14T09:00:00Z");
const at = (hours: number) => new Date(NOW.getTime() + hours * H);

const jobRow = { title: "Finance Lead", description: "Billing.", seniority: "Senior", lengthMinutes: 45 };
const guide = templateGuide(jobRow);
const three = stagePresets(guide).find((p) => p.id === "three")!.stages;
const meetingPlan: StageDef[] = three.map((s, i) => (i === 2 ? { ...s, kind: "meeting" as const, provider: "zoom" as const } : s));

let db: Db;
beforeAll(async () => {
  db = await openDb(`file:${path.join(mkdtempSync(path.join(tmpdir(), "interviewer-stages-context-")), "t.db")}`);
  await db.insert(jobs).values({ id: "job1", ...jobRow, language: "en-US", status: "published", guide, createdAt: NOW, updatedAt: NOW });
});

let n = 0;
type Row = Partial<Pick<Candidate, "status" | "decision" | "openAt" | "closeAt" | "cancelledAt" | "deletedAt" | "meetingAt" | "kind">>;

/** An application and its session rows (one per entry of `rows`, stage index = position). */
async function build(opts: { mode: StageMode; stages: StageDef[] | null; rows: Row[]; appStatus?: "active" | "rejected" | "closed"; appDeleted?: boolean }) {
  n += 1;
  const appId = `app-${n}`;
  await db.insert(applications).values({ id: appId, jobId: "job1", mode: opts.mode, stages: opts.stages, status: opts.appStatus ?? "active", deletedAt: opts.appDeleted ? NOW : null, createdAt: NOW });
  const ids: string[] = [];
  for (const [i, r] of opts.rows.entries()) {
    const id = `c-${n}-${i}`;
    ids.push(id);
    await db.insert(candidates).values({
      id,
      jobId: "job1",
      name: "Pat Example",
      email: "pat@example.com",
      tokenHash: `hash-${n}-${i}`,
      tokenExpiresAt: at(24 * 7),
      createdAt: NOW,
      applicationId: appId,
      stageIndex: i,
      stageId: opts.stages?.[i]?.id ?? null,
      ...r,
    });
  }
  return { appId, ids };
}
const ctx = (id: string) => loadStageContext(db, { id }, NOW);

describe("loadStageContext", () => {
  it("is undefined for combined, single-stage and legacy rows, and for unknown ids", async () => {
    const combined = await build({ mode: "combined", stages: null, rows: [{}] });
    const single = await build({ mode: "gated", stages: three.slice(0, 1), rows: [{}] });
    expect(await ctx(combined.ids[0]!)).toBeUndefined();
    expect(await ctx(single.ids[0]!)).toBeUndefined();
    await db.insert(candidates).values({ id: "legacy", jobId: "job1", name: "L", email: "l@example.com", tokenHash: "legacy-hash", tokenExpiresAt: at(100), createdAt: NOW });
    expect(await ctx("legacy")).toBeUndefined();
    expect(await ctx("ghost")).toBeUndefined();
  });

  it("an erased single-stage or combined link stays 'not valid' (undefined), as today", async () => {
    const a = await build({ mode: "combined", stages: null, rows: [{ deletedAt: NOW }], appDeleted: true });
    expect(await ctx(a.ids[0]!)).toBeUndefined();
  });

  it("open: stage 1 of 3 with its title, length and no window", async () => {
    const { ids } = await build({ mode: "gated", stages: three, rows: [{}] });
    expect(await ctx(ids[0]!)).toMatchObject({ stageN: 1, stageM: 3, title: three[0]!.title, view: "open", lengthMin: three[0]!.lengthMin, nextStepKind: "none" });
  });

  it("not_open_yet: scheduled, window starts later", async () => {
    const { ids } = await build({ mode: "scheduled", stages: three, rows: [{ openAt: at(48), closeAt: at(72) }] });
    const c = await ctx(ids[0]!);
    expect(c).toMatchObject({ view: "not_open_yet", windowStart: at(48).getTime(), windowEnd: at(72).getTime(), nextStepKind: "none" });
  });

  it("open inside the window, closed after it when the candidate never started", async () => {
    const inside = await build({ mode: "scheduled", stages: three, rows: [{ openAt: at(-1), closeAt: at(5) }] });
    expect((await ctx(inside.ids[0]!))?.view).toBe("open");
    const over = await build({ mode: "scheduled", stages: three, rows: [{ openAt: at(-10), closeAt: at(-2) }] });
    expect((await ctx(over.ids[0]!))?.view).toBe("closed");
  });

  it("the window end is exclusive and the start is inclusive (server time only)", async () => {
    const atClose = await build({ mode: "scheduled", stages: three, rows: [{ openAt: at(-5), closeAt: NOW }] });
    expect((await ctx(atClose.ids[0]!))?.view).toBe("closed");
    const atOpen = await build({ mode: "scheduled", stages: three, rows: [{ openAt: NOW, closeAt: at(5) }] });
    expect((await ctx(atOpen.ids[0]!))?.view).toBe("open");
  });

  it("confirming: window open but the previous stage was not proceeded; not_open_yet while the window has not started", async () => {
    const waiting = await build({ mode: "scheduled", stages: three, rows: [{ status: "completed", decision: null }, { openAt: at(-1), closeAt: at(5) }] });
    expect((await ctx(waiting.ids[1]!))?.view).toBe("confirming");
    const early = await build({ mode: "scheduled", stages: three, rows: [{ status: "completed", decision: null }, { openAt: at(10), closeAt: at(20) }] });
    expect((await ctx(early.ids[1]!))?.view).toBe("not_open_yet");
    const held = await build({ mode: "scheduled", stages: three, rows: [{ status: "completed", decision: "hold" }, { openAt: at(-1), closeAt: at(5) }] });
    expect((await ctx(held.ids[1]!))?.view).toBe("confirming");
    const proceeded = await build({ mode: "scheduled", stages: three, rows: [{ status: "completed", decision: "proceed" }, { openAt: at(-1), closeAt: at(5) }] });
    expect((await ctx(proceeded.ids[1]!))?.view).toBe("open");
  });

  it("cancelled: a rejected application, a cancelled row, and a closed application give a neutral view for a stage that did not take place", async () => {
    const rejected = await build({ mode: "scheduled", stages: three, appStatus: "rejected", rows: [{ status: "completed", decision: "reject" }, { openAt: at(1), closeAt: at(5) }] });
    expect((await ctx(rejected.ids[1]!))?.view).toBe("cancelled");
    const cancelled = await build({ mode: "gated", stages: three, rows: [{ cancelledAt: NOW }] });
    expect((await ctx(cancelled.ids[0]!))?.view).toBe("cancelled");
    const closed = await build({ mode: "scheduled", stages: three, appStatus: "closed", rows: [{ status: "completed", decision: "hold" }, { openAt: at(1), closeAt: at(5) }] });
    expect((await ctx(closed.ids[1]!))?.view).toBe("cancelled");
  });

  it("cancelled carries no reason: nothing in the context says rejected, and no personal data is in it", async () => {
    const rejected = await build({ mode: "gated", stages: three, appStatus: "rejected", rows: [{ status: "completed", decision: "reject" }, { cancelledAt: NOW }] });
    const c = await ctx(rejected.ids[1]!);
    const text = JSON.stringify(c);
    expect(text).not.toMatch(/reject|decision|Pat Example|pat@example|hash-/i);
    // hasMeetingStage is a plan-level fact (no personal data, nothing about this application's outcome).
    expect(Object.keys(c!).sort()).toEqual(["agencyTz", "hasMeetingStage", "meetingPlatformCount", "lengthMin", "nextStepKind", "stageM", "stageN", "title", "view"].sort());
  });

  it("done: a finished stage shows the closing page even when the application was rejected afterwards (approved R5)", async () => {
    const rejected = await build({ mode: "gated", stages: three, appStatus: "rejected", rows: [{ status: "completed", decision: "reject" }] });
    expect((await ctx(rejected.ids[0]!))?.view).toBe("done");
    const plain = await build({ mode: "gated", stages: three, rows: [{ status: "completed" }] });
    expect((await ctx(plain.ids[0]!))?.view).toBe("done");
    const advanced = await build({ mode: "gated", stages: three, rows: [{ status: "completed", decision: "proceed" }, {}] });
    expect((await ctx(advanced.ids[0]!))?.view).toBe("done");
  });

  it("withdrawn: an erased multi-stage application resolves to withdrawn from any of its links", async () => {
    const erased = await build({ mode: "gated", stages: three, appDeleted: true, rows: [{ status: "completed", deletedAt: NOW }, { deletedAt: NOW }] });
    for (const id of erased.ids) expect(await ctx(id)).toMatchObject({ view: "withdrawn", stageM: 3 });
    // The row alone being erased (the application not yet marked) is withdrawn too.
    const rowOnly = await build({ mode: "scheduled", stages: three, rows: [{ deletedAt: NOW }] });
    expect((await ctx(rowOnly.ids[0]!))?.view).toBe("withdrawn");
  });

  it("nextStepKind: gated is contact_if_next on every finished stage, including the last", async () => {
    const mid = await build({ mode: "gated", stages: three, rows: [{ status: "completed" }] });
    expect((await ctx(mid.ids[0]!))?.nextStepKind).toBe("contact_if_next");
    const last = await build({ mode: "gated", stages: three, rows: [{ status: "completed", decision: "proceed" }, { status: "completed", decision: "proceed" }, { status: "completed" }] });
    expect((await ctx(last.ids[2]!))?.nextStepKind).toBe("contact_if_next");
    expect((await ctx(last.ids[2]!))?.nextStageTitle).toBeUndefined();
  });

  it("nextStepKind: scheduled non-final with a planned next session is next_planned with its start and title; otherwise contact_if_next", async () => {
    const planned = await build({ mode: "scheduled", stages: three, rows: [{ status: "completed", openAt: at(-3), closeAt: at(-1) }, { openAt: at(24), closeAt: at(30) }, { openAt: at(48), closeAt: at(52) }] });
    expect(await ctx(planned.ids[0]!)).toMatchObject({ view: "done", nextStepKind: "next_planned", nextStageStart: at(24).getTime(), nextStageTitle: three[1]!.title });
    const noNext = await build({ mode: "scheduled", stages: three, rows: [{ status: "completed", openAt: at(-3), closeAt: at(-1) }, { openAt: at(24), closeAt: at(30), cancelledAt: NOW }] });
    expect((await ctx(noNext.ids[0]!))?.nextStepKind).toBe("contact_if_next");
    const final = await build({ mode: "scheduled", stages: three, rows: [{ status: "completed", decision: "proceed" }, { status: "completed", decision: "proceed" }, { status: "completed", openAt: at(-3), closeAt: at(-1) }] });
    expect((await ctx(final.ids[2]!))?.nextStepKind).toBe("contact_if_next");
  });

  it("nextStepKind is none unless the stage is done", async () => {
    const views = [
      await build({ mode: "scheduled", stages: three, rows: [{ openAt: at(5), closeAt: at(9) }] }),
      await build({ mode: "scheduled", stages: three, rows: [{ openAt: at(-9), closeAt: at(-5) }] }),
      await build({ mode: "gated", stages: three, rows: [{}] }),
    ];
    for (const v of views) expect((await ctx(v.ids[0]!))?.nextStepKind).toBe("none");
  });

  it("plannedStart is the meeting time of a meeting stage, and absent for an AI stage", async () => {
    const meeting = await build({ mode: "scheduled", stages: meetingPlan, rows: [{ status: "completed", decision: "proceed" }, { status: "completed", decision: "proceed" }, { kind: "meeting", meetingAt: at(30), openAt: at(-1), closeAt: at(40) }] });
    expect(await ctx(meeting.ids[2]!)).toMatchObject({ view: "open", plannedStart: at(30).getTime() });
    const ai = await build({ mode: "gated", stages: meetingPlan, rows: [{}] });
    expect((await ctx(ai.ids[0]!))?.plannedStart).toBeUndefined();
  });

  it("the stage title and length come from the plan frozen on the application, not from the job", async () => {
    const frozen = three.map((s, i) => (i === 0 ? { ...s, title: "Frozen title", lengthMin: 17 } : s));
    const { ids } = await build({ mode: "gated", stages: frozen, rows: [{}] });
    await db.update(jobs).set({ stages: three.map((s) => ({ ...s, title: "Edited later" })) }).where(eq(jobs.id, "job1"));
    expect(await ctx(ids[0]!)).toMatchObject({ title: "Frozen title", lengthMin: 17 });
  });

  it("uses the server clock it is given: the same row gives a different view as time moves", async () => {
    const { ids } = await build({ mode: "scheduled", stages: three, rows: [{ openAt: at(1), closeAt: at(2) }] });
    const view = async (h: number) => (await loadStageContext(db, { id: ids[0]! }, at(h)))?.view;
    expect([await view(0), await view(1), await view(1.5), await view(2), await view(3)]).toEqual(["not_open_yet", "open", "open", "closed", "closed"]);
  });
});
