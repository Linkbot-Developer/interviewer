import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));

import { regenerateInviteAction, reopenInterviewAction } from "@/app/dashboard/actions";
import { finalize } from "@/lib/interview/session";
import { purgeExpired, recomputeRetention, stagesMaxRetentionDays } from "@/lib/retention";
import { candidateRow } from "../helpers/app-db";
import { D, H, PLAN, applicationRow, applicationRows, completedStage, db, proceededStage, signIn, stageSeeder, useStagesDb, type StageRow } from "./stages-b1-fixture";

const SINGLE = [PLAN[0]!];
const seed = stageSeeder("f1");
const capOf = (a: { createdAt: Date }) => a.createdAt.getTime() + stagesMaxRetentionDays(30) * D;

useStagesDb("stages-b1fix1");

describe("D. one retention date per multi-stage application, capped at created + the cap", () => {
  it("finalize of a stage in an old application does not write a per-row date and stays within the cap", async () => {
    const s = await seed([{ stageIndex: 0, status: "started", startedAt: new Date(Date.now() - H) }, { stageIndex: 1 }], { app: { createdAt: new Date(Date.now() - 175 * D) } });
    await finalize(db, await candidateRow(db, s.ids[0]!), "completed");
    const app = await applicationRow(s.appId);
    expect(app.purgeAfter!.getTime()).toBeLessThanOrEqual(capOf(app));
    for (const r of await applicationRows(s.appId)) expect(r.purgeAfter!.getTime(), `stage ${r.stageIndex}`).toBe(app.purgeAfter!.getTime());
  });
  it("a single session keeps today's rule: completion + retention days", async () => {
    const s = await seed([{ stageIndex: 0, status: "started", startedAt: new Date(Date.now() - H) }], { legacy: true });
    const row = await candidateRow(db, s.ids[0]!);
    const before = Date.now();
    const out = await finalize(db, row, "completed");
    expect(out.purgeAfter!.getTime()).toBeGreaterThanOrEqual(before + 30 * D);
    expect(out.purgeAfter!.getTime()).toBeLessThanOrEqual(Date.now() + 30 * D);
  });
  it("regenerating a link on an old application stays within created + cap", async () => {
    await signIn();
    const s = await seed([proceededStage(0), { stageIndex: 1 }], { app: { createdAt: new Date(Date.now() - 175 * D) } });
    const r = await regenerateInviteAction(s.ids[1]!);
    expect(r.ok).toBe(true);
    const app = await applicationRow(s.appId);
    expect(app.purgeAfter!.getTime()).toBeLessThanOrEqual(capOf(app));
    expect((await candidateRow(db, s.ids[1]!)).purgeAfter!.getTime()).toBe(app.purgeAfter!.getTime());
  });
  it("recomputeRetention itself never goes past the cap", async () => {
    const s = await seed([completedStage(0), { stageIndex: 1, tokenExpiresAt: new Date(Date.now() + 90 * D) }], { app: { createdAt: new Date(Date.now() - 170 * D) } });
    await recomputeRetention(db, s.appId);
    const app = await applicationRow(s.appId);
    expect(app.purgeAfter!.getTime()).toBeLessThanOrEqual(capOf(app));
  });
  it("purgeExpired follows the application's date, not a later date on one session", async () => {
    const s = await seed([completedStage(0, { decision: "hold", decisionAt: new Date(), decisionBy: "r", purgeAfter: new Date(Date.now() + 30 * D) })], { app: { purgeAfter: new Date(Date.now() - D), status: "active" } });
    await purgeExpired(db);
    expect((await candidateRow(db, s.ids[0]!)).deletedAt).not.toBeNull();
  });
});

describe("E. a gated stage that is unlocked but not sent yet is kept until the cap, not longer", () => {
  const make = async () => {
    const createdAt = new Date(Date.now() - 38 * D);
    return seed([proceededStage(0, { decisionAt: new Date(Date.now() - 37 * D), purgeAfter: new Date(Date.now() - D) }), { stageIndex: 1, tokenExpiresAt: new Date(Date.now() - 8 * D), purgeAfter: new Date(Date.now() - D), unlockedAt: new Date(Date.now() - 37 * D) }], { app: { createdAt, purgeAfter: new Date(Date.now() - D) } });
  };
  it("Advance + 38 days: not purged", async () => {
    const s = await make();
    await purgeExpired(db);
    expect((await applicationRows(s.appId)).some((r) => r.deletedAt)).toBe(false);
  });
  it("purged exactly at the cap: not before, not after", async () => {
    const s = await make();
    const cap = capOf(await applicationRow(s.appId));
    await purgeExpired(db, "system", new Date(cap - H));
    expect((await applicationRows(s.appId)).some((r) => r.deletedAt), "an hour before the cap").toBe(false);
    await purgeExpired(db, "system", new Date(cap + H));
    expect((await applicationRows(s.appId)).every((r) => r.deletedAt), "an hour after the cap").toBe(true);
  });
});

describe("R2-1. a single-session application purges on the SESSION's own date, never on the application's", () => {
  const single = (row: Partial<StageRow>, appPurge: Date | null = new Date(Date.now() - D)) =>
    seed([{ stageIndex: 0, ...row }], { plan: SINGLE, mode: "combined", app: { purgeAfter: appPurge, stages: null } });
  const expectPurged = async (id: string) => expect((await candidateRow(db, id)).deletedAt).not.toBeNull();
  const leftAlone = async (s: { ids: string[] }) => expect((await candidateRow(db, s.ids[0]!)).deletedAt).toBeNull();

  it("a session completed late: application date older than the row date is ignored until the row date", async () => {
    const s = await single(completedStage(0, { purgeAfter: new Date(Date.now() + 10 * D) }));
    await purgeExpired(db);
    await leftAlone(s);
    await purgeExpired(db, "system", new Date(Date.now() + 11 * D));
    await expectPurged(s.ids[0]!);
  });
  it("a late finish (finalize) of a session whose application date was set at invite", async () => {
    const s = await single({ status: "started", startedAt: new Date(Date.now() - H), purgeAfter: new Date(Date.now() - D) });
    await finalize(db, await candidateRow(db, s.ids[0]!), "completed");
    await purgeExpired(db);
    await leftAlone(s);
  });
  it("a row copied by the 0011 backfill (same date on both, no stage plan) then finalized later", async () => {
    const past = new Date(Date.now() - 2 * D);
    const s = await seed([{ stageIndex: 0, status: "started", startedAt: new Date(Date.now() - H), purgeAfter: past }], { legacy: false, plan: SINGLE, mode: "combined", app: { purgeAfter: past, stages: null } });
    await finalize(db, await candidateRow(db, s.ids[0]!), "candidate_ended");
    await purgeExpired(db);
    await leftAlone(s);
  });
  it("regenerate moves the row date later and the old application date does not erase it", async () => {
    await signIn();
    const s = await single({ purgeAfter: new Date(Date.now() - D), tokenExpiresAt: new Date(Date.now() - H) });
    expect((await regenerateInviteAction(s.ids[0]!)).ok).toBe(true);
    expect((await candidateRow(db, s.ids[0]!)).purgeAfter!.getTime()).toBeGreaterThan(Date.now());
    await purgeExpired(db);
    await leftAlone(s);
  });
  it("reopen moves the row date later and the old application date does not erase it", async () => {
    await signIn();
    const s = await single({ status: "completed", completedAt: new Date(Date.now() - H), endedReason: "time_limit", purgeAfter: new Date(Date.now() - D) });
    expect((await reopenInterviewAction(s.ids[0]!)).ok).toBe(true);
    await purgeExpired(db);
    await leftAlone(s);
  });
  it("a late meeting import (row date later than the application's) is left alone, and a loose legacy row purges on its own date", async () => {
    const s = await single({ kind: "meeting", meetingProvider: "zoom", status: "completed", completedAt: new Date(Date.now() - H), transcriptImportedAt: new Date(), purgeAfter: new Date(Date.now() + 25 * D) });
    await purgeExpired(db);
    await leftAlone(s);
    const legacy = await seed([completedStage(0, { purgeAfter: new Date(Date.now() - H) })], { legacy: true });
    await purgeExpired(db);
    await expectPurged(legacy.ids[0]!);
  });
  it("the row date being due still purges a single-session application", async () => {
    const s = await single(completedStage(0, { purgeAfter: new Date(Date.now() - H) }), new Date(Date.now() + 40 * D));
    await purgeExpired(db);
    await expectPurged(s.ids[0]!);
  });
});
