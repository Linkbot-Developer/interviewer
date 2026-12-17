import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/llm", async () => (await import("./prompt-capture")).capturingLlm());

import type { Db } from "@/lib/db";
import { applications, candidates, turns, type Job } from "@/lib/db/schema";
import type { Guide } from "@/lib/guide/schema";
import { runTurn } from "@/lib/interview/engine";
import { allowedMinutes, touch } from "@/lib/interview/session";
import { initialState } from "@/lib/interview/state";
import { guideForStage, loadSessionJob, sessionGuide, sessionJob } from "@/lib/stages/guide";
import type { StageDef } from "@/lib/stages/types";
import { candidateRow } from "../helpers/app-db";
import { drain } from "../helpers/stream";
import { captured } from "./prompt-capture";
import { MIN, compIds, guide, openGuideDb, sessionMaker, three, two } from "./stages-guide-fixture";

const ids = (g: Guide) => g.rounds.map((r) => r.id);

let db: Db;
let jobRow: Job;
let session: ReturnType<typeof sessionMaker>;
beforeAll(async () => {
  ({ db, jobRow } = await openGuideDb());
  session = sessionMaker(db);
});
beforeEach(() => {
  captured.length = 0;
  process.env.ANTHROPIC_API_KEY = "test-not-a-real-key";
});

describe("guideForStage (pure)", () => {
  it("keeps only the stage's rounds, in guide order, with the competencies those rounds carry", () => {
    for (const stage of three) {
      const g = guideForStage(guide, stage);
      expect(ids(g)).toEqual(guide.rounds.filter((r) => stage.roundIds.includes(r.id)).map((r) => r.id));
      expect(compIds(g)).toEqual(compIds({ rounds: guide.rounds.filter((r) => stage.roundIds.includes(r.id)) }));
    }
    expect(three.flatMap((s) => compIds(guideForStage(guide, s))).sort()).toEqual(compIds(guide).sort());
  });

  it("does not change its input, and ignores round ids the guide does not have", () => {
    const before = JSON.stringify(guide);
    const g = guideForStage(guide, { ...three[0]!, roundIds: [...three[0]!.roundIds, "ghost"] });
    expect(JSON.stringify(guide)).toBe(before);
    expect(ids(g)).toEqual(three[0]!.roundIds);
  });

  it("falls back to the whole guide when no round matches, instead of an empty interview", () => {
    expect(guideForStage(guide, { ...three[0]!, roundIds: ["ghost"] })).toEqual(guide);
  });
});

describe("sessionGuide / sessionJob: combined, single-stage and legacy are today's job, deep-equal", () => {
  it("returns an unmodified guide and the job's own length", async () => {
    const legacy = await session(null, 0, { started: false });
    const combined = await session(null, 0, { mode: "combined", started: false });
    const single = await session([{ ...three[0]!, roundIds: ids(guide), lengthMin: 20 }], 0, { mode: "gated", started: false });
    for (const c of [legacy, combined, single]) {
      const [app] = await db.select().from(applications).where(eq(applications.id, c.applicationId!));
      expect(sessionGuide(jobRow, c, app)).toEqual(jobRow.guide);
      expect(sessionJob(jobRow, c, app)).toEqual(jobRow);
      expect((await loadSessionJob(db, jobRow, c)).lengthMinutes).toBe(45);
      expect(await loadSessionJob(db, jobRow, c)).toEqual(jobRow);
    }
    expect(sessionGuide(jobRow, { stageId: null, stageIndex: 0 }, null)).toEqual(jobRow.guide);
  });
});

describe("a 2-stage job", () => {
  it("projects the stage's rounds, competencies and its own length; finds the stage by id, then by index", async () => {
    const stage0 = await session(two, 0, { started: false });
    const stage1 = await session(two, 1, { started: false });
    const j0 = await loadSessionJob(db, jobRow, stage0);
    const j1 = await loadSessionJob(db, jobRow, stage1);
    expect(ids(j0.guide)).toEqual(two[0]!.roundIds);
    expect(ids(j1.guide)).toEqual(two[1]!.roundIds);
    expect(j0.lengthMinutes).toBe(two[0]!.lengthMin);
    expect(j1.lengthMinutes).toBe(two[1]!.lengthMin);
    expect(j0.title).toBe(jobRow.title);
    const noId = { ...stage1, stageId: null };
    expect(ids((await loadSessionJob(db, jobRow, noId)).guide)).toEqual(two[1]!.roundIds);
    expect(await loadSessionJob(db, j0, stage0)).toEqual(j0);
  });

  it("allowedMinutes uses the stage length, with the candidate's extra time", async () => {
    const c = await session(two, 0, { started: false });
    const sj = await loadSessionJob(db, jobRow, c);
    expect(allowedMinutes(sj, { timeFactor: 100 })).toBe(two[0]!.lengthMin);
    expect(allowedMinutes(sj, { timeFactor: 150 })).toBe(two[0]!.lengthMin * 1.5);
    expect(allowedMinutes(jobRow, { timeFactor: 100 })).toBe(45);
  });

  it("touch closes a stage session at the stage's allowance, not the job's", async () => {
    const short: StageDef[] = [{ ...two[0]!, lengthMin: 10 }, two[1]!];
    const c = await session(short, 0);
    const startedAgo = new Date(Date.now() - 25 * MIN);
    await db.update(candidates).set({ startedAt: startedAgo, lastSeenAt: new Date(Date.now() - 5_000) }).where(eq(candidates.id, c.id));
    const row = await candidateRow(db, c.id);
    const sj = await loadSessionJob(db, jobRow, row);
    const after = await touch(db, row, allowedMinutes(sj, row));
    expect(after.status).toBe("completed");
    expect(after.endedReason).toBe("time_limit");
    const control = await session(null);
    await db.update(candidates).set({ startedAt: startedAgo, lastSeenAt: new Date(Date.now() - 5_000) }).where(eq(candidates.id, control.id));
    const crow = await candidateRow(db, control.id);
    expect((await touch(db, crow, allowedMinutes(await loadSessionJob(db, jobRow, crow), crow))).status).toBe("started");
  });

  it("the turn loop of stage 1 never emits a round outside its roundIds, and the prompt describes only those rounds", async () => {
    const c = await session(two, 0);
    const own = new Set(two[0]!.roundIds);
    let row = c;
    await drain(await runTurn(db, row, jobRow, { kind: "continue" }));
    for (let i = 0; i < 40; i++) {
      row = await candidateRow(db, c.id);
      if (row.state?.done) break;
      await drain(await runTurn(db, row, jobRow, { kind: "answer", text: "I led the migration, split the work in three parts, and we shipped it in six weeks with no incidents.", source: "voice" }));
    }
    row = await candidateRow(db, c.id);
    expect(row.state?.done).toBe(true);
    const all = await db.select().from(turns).where(eq(turns.candidateId, c.id));
    expect(all.length).toBeGreaterThan(4);
    expect(all.every((t) => own.has(t.roundId))).toBe(true);
    const outside = guide.rounds.filter((r) => !own.has(r.id));
    expect(captured.length).toBeGreaterThan(0);
    for (const call of captured) {
      for (const r of outside) expect(call.stable + call.volatile).not.toContain(r.title);
    }
    expect(captured[0]!.stable).toContain(`Stage 1 of 2: ${two[0]!.title}`);
  });

  it("the later stage runs its own rounds only, and says which stage it is", async () => {
    const c = await session(two, 1);
    const own = new Set(two[1]!.roundIds);
    await drain(await runTurn(db, c, jobRow, { kind: "continue" }));
    let row = await candidateRow(db, c.id);
    for (let i = 0; i < 60 && !row.state?.done; i++) {
      await drain(await runTurn(db, row, jobRow, { kind: "answer", text: "We compared two options, picked the simpler one, and measured the result a month later.", source: "voice" }));
      row = await candidateRow(db, c.id);
    }
    const all = await db.select().from(turns).where(eq(turns.candidateId, c.id));
    expect(all.every((t) => own.has(t.roundId))).toBe(true);
    expect(captured[0]!.stable).toContain(`Stage 2 of 2: ${two[1]!.title}`);
    expect(captured[0]!.volatile).toMatch(new RegExp(`conversation has ${two[1]!.roundIds.length} short parts`));
  });

  it("each stage has its own closing line (stage n of m); the last stage and a combined session close as today", async () => {
    const stateAtEnd = (g: Guide) => ({ ...initialState(), roundIndex: g.rounds.length - 1, askedInRound: 9, seedIndex: 9 });
    const closing = async (plan: StageDef[] | null, idx: number) => {
      const sg = plan && plan.length > 1 ? guideForStage(guide, plan[idx]!) : guide;
      const c = await session(plan, idx, { state: stateAtEnd(sg) });
      const last = sg.rounds[sg.rounds.length - 1]!;
      await db.insert(turns).values({ candidateId: c.id, seq: 1, role: "interviewer", roundId: last.id, text: "Last question?", tMs: 0 });
      await db.update(candidates).set({ startedAt: new Date(Date.now() - 60 * MIN) }).where(eq(candidates.id, c.id));
      await drain(await runTurn(db, await candidateRow(db, c.id), jobRow, { kind: "answer", text: "That is my final answer, thank you for asking.", source: "voice" }));
      const all = await db.select().from(turns).where(eq(turns.candidateId, c.id));
      return all.filter((t) => t.role === "interviewer").map((t) => t.text).join("\n");
    };
    const first = await closing(two, 0);
    expect(first).toContain(`end of stage 1 of 2`);
    expect(first).toContain("The AI does not make that decision.");
    const last = await closing(two, 1);
    expect(last).toContain("That brings us to the end of the interview.");
    const plain = await closing(null, 0);
    expect(plain).toContain("That brings us to the end of the interview.");
    expect(plain).not.toMatch(/stage \d of \d/i);
  });
});
