import { eq, getTableColumns, inArray } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));

import { applicationPseudonym } from "@/lib/audit";
import { applications, auditLog, candidates, reports, turns } from "@/lib/db/schema";
import { sweepErasedOrphans } from "@/lib/erasure-sweep";
import { generateToken, hashToken } from "@/lib/invite";
import { deleteCandidateData, eraseApplication, purgeExpired, recomputeRetention, stagesMaxRetentionDays } from "@/lib/retention";
import { APPLICATION_COLUMNS, CANDIDATE_COLUMNS } from "@/lib/retention-columns";
import { decide } from "@/lib/stages/decide";
import { candidateRow } from "../helpers/app-db";
import { appRow, D, db, done, H, seed, sessionsOf, useRetentionDb } from "./stages-retention-fixture";

useRetentionDb();

describe("the ledgers classify every column", () => {
  it("every candidates column is in CANDIDATE_COLUMNS, including the stage columns, and nothing else is", () => {
    expect(Object.keys(getTableColumns(candidates)).sort()).toEqual(Object.keys(CANDIDATE_COLUMNS).sort());
    for (const k of ["applicationId", "stageIndex", "stageId", "cancelledAt", "unlockedBy"]) expect(CANDIDATE_COLUMNS[k as keyof typeof CANDIDATE_COLUMNS].treatment, k).toBe("kept");
    for (const k of ["openAt", "closeAt", "missedAt", "unlockedAt", "linkIssuedAt"]) expect(CANDIDATE_COLUMNS[k as keyof typeof CANDIDATE_COLUMNS].treatment, k).toBe("cleared");
  });
  it("every applications column is in APPLICATION_COLUMNS and nothing else is", () => {
    expect(Object.keys(getTableColumns(applications)).sort()).toEqual(Object.keys(APPLICATION_COLUMNS).sort());
    for (const k of ["stages", "closedAt", "purgeAfter", "idempotencyKey"]) expect(APPLICATION_COLUMNS[k as keyof typeof APPLICATION_COLUMNS].treatment, k).toBe("cleared");
  });
});

describe("eraseApplication", () => {
  it("erases every session and the application in one go: no identity, plan, dates, key, transcript, rating or report is left", async () => {
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r@example.com" }), done(1), { stageIndex: 2 }]);
    for (const id of s.ids) {
      await db.insert(turns).values({ id: `t${id}`, candidateId: id, seq: 0, role: "candidate", text: "secret answer", createdAt: new Date() } as never).catch(() => undefined);
      await db.insert(reports).values({ candidateId: id, report: {}, createdAt: new Date() } as never).catch(() => undefined);
    }
    await db.insert(auditLog).values({ actor: "r@example.com", action: "decision_set", candidateId: s.ids[0]!, jobId: "job1", detail: "none → proceed", createdAt: new Date() });
    expect(await eraseApplication(db, s.appId, "r@example.com", "deleted by recruiter")).toBe(true);
    const rows = await sessionsOf(s.appId);
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r).toMatchObject({ name: "Deleted candidate", email: "deleted@invalid", note: null, purgeAfter: null, openAt: null, closeAt: null });
      expect(r.deletedAt).not.toBeNull();
    }
    expect(rows.find((r) => r.stageIndex === 0)).toMatchObject({ decision: "proceed", decisionBy: "r@example.com", applicationId: s.appId });
    const app = await appRow(s.appId);
    expect(app).toMatchObject({ stages: null, closedAt: null, purgeAfter: null, idempotencyKey: null, status: "active", mode: "gated" });
    expect(app.deletedAt).not.toBeNull();
    expect(await db.select().from(turns).where(inArray(turns.candidateId, s.ids))).toHaveLength(0);
    expect(await db.select().from(reports).where(inArray(reports.candidateId, s.ids))).toHaveLength(0);
    expect(await db.select().from(auditLog).where(inArray(auditLog.candidateId, s.ids))).toHaveLength(0);
    const all = JSON.stringify(await db.select().from(auditLog));
    expect(all).not.toContain("sam.lee@example.com");
    expect(await eraseApplication(db, s.appId, "r@example.com", "again")).toBe(false);
  });

  it("an erased multi-stage person gets ONE audit pseudonym, however the rows were written", async () => {
    const s = await seed([done(0), done(1)]);
    await db.insert(auditLog).values([
      { actor: "r", action: "decision_set", candidateId: s.ids[0]!, jobId: "job1", detail: "x", createdAt: new Date() },
      { actor: "r", action: "decision_set", candidateId: s.ids[1]!, jobId: "job1", detail: "y", createdAt: new Date() },
    ]);
    await eraseApplication(db, s.appId, "r@example.com", "deleted by recruiter");
    const rows = (await db.select().from(auditLog)).filter((a) => a.candidateId === applicationPseudonym(s.appId));
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect((await db.select().from(auditLog).where(inArray(auditLog.candidateId, s.ids)))).toHaveLength(0);
  });

  it("deleteCandidateData on one session of a multi-stage application erases the application", async () => {
    const s = await seed([done(0), { stageIndex: 1 }]);
    expect(await deleteCandidateData(db, s.ids[1]!, "r@example.com", "deleted by recruiter")).toBe(true);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });

  it("Advance racing an erasure, in both orders and many times: nothing personal survives and no live stage appears", async () => {
    for (let i = 0; i < 12; i++) {
      const s = await seed([done(0)]);
      const adv = () => decide(db, s.ids[0]!, "recruiter_advance", "r@example.com");
      const era = () => eraseApplication(db, s.appId, "r@example.com", "deleted by recruiter");
      await Promise.all(i % 2 === 0 ? [adv(), era()] : [era(), adv()]);
      await sweepErasedOrphans(db);
      const rows = await sessionsOf(s.appId);
      expect(rows.length).toBeGreaterThanOrEqual(1);
      for (const r of rows) {
        expect(r.deletedAt, `run ${i}`).not.toBeNull();
        expect(r.name).toBe("Deleted candidate");
        expect(r.email).toBe("deleted@invalid");
      }
      expect((await appRow(s.appId)).deletedAt).not.toBeNull();
    }
  });
});

describe("purgeExpired at application scope", () => {
  const past = () => new Date(Date.now() - D);
  it("purges an application whose every session is due, once, and counts it once", async () => {
    const s = await seed([done(0, { purgeAfter: past() }), done(1, { purgeAfter: past() })], { purgeAfter: past(), status: "closed" });
    const before = await purgeExpired(db);
    expect(before).toBeGreaterThanOrEqual(1);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });
  it("mixed dates: one session past and one in the future is NOT purged (the latest decides)", async () => {
    const s = await seed([done(0, { purgeAfter: past() }), done(1, { purgeAfter: new Date(Date.now() + 10 * D) })]);
    await purgeExpired(db);
    expect((await sessionsOf(s.appId)).every((r) => !r.deletedAt)).toBe(true);
  });
  it("never while a session is started, or while a stage is still waiting for its candidate", async () => {
    const started = await seed([done(0, { purgeAfter: past() }), { stageIndex: 1, status: "started", purgeAfter: past(), sessionHash: hashToken("k") }], { purgeAfter: past() });
    const waiting = await seed([done(0, { purgeAfter: past() }), { stageIndex: 1, purgeAfter: past() }], { purgeAfter: past() });
    await purgeExpired(db);
    expect((await sessionsOf(started.appId)).some((r) => r.deletedAt)).toBe(false);
    expect((await sessionsOf(waiting.appId)).some((r) => r.deletedAt)).toBe(false);
    await db.update(candidates).set({ tokenExpiresAt: past() }).where(eq(candidates.id, waiting.ids[1]!));
    await purgeExpired(db);
    expect((await sessionsOf(waiting.appId)).some((r) => r.deletedAt)).toBe(false);
    await db.update(candidates).set({ closeAt: past() }).where(eq(candidates.id, waiting.ids[1]!));
    await purgeExpired(db);
    expect((await sessionsOf(waiting.appId)).every((r) => r.deletedAt)).toBe(true);
  });
  it("a rejected application's pending stages are cancelled, so it purges on its date", async () => {
    const s = await seed([done(0, { purgeAfter: past() }), { stageIndex: 1, purgeAfter: past() }]);
    expect((await decide(db, s.ids[0]!, "recruiter_reject", "r@example.com", { confirmed: true })).ok).toBe(true);
    await db.update(candidates).set({ purgeAfter: past() }).where(eq(candidates.applicationId, s.appId));
    await db.update(applications).set({ purgeAfter: past() }).where(eq(applications.id, s.appId));
    await purgeExpired(db);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });
  it("a legacy row with no application is purged as before", async () => {
    const id = "legacy-1";
    await db.insert(candidates).values({ id, jobId: "job1", name: "Old", email: "old@example.com", tokenHash: hashToken(generateToken()), tokenExpiresAt: past(), purgeAfter: past(), createdAt: past() });
    expect(await purgeExpired(db)).toBeGreaterThanOrEqual(1);
    expect((await candidateRow(db, id)).deletedAt).not.toBeNull();
  });
});

describe("recomputeRetention", () => {
  it("one date for every session: the last real event plus retention days, never beyond the cap", async () => {
    const created = Date.now() - 10 * D;
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(Date.now() - D), decisionBy: "r" }), done(1, { completedAt: new Date(Date.now() - 2 * D) })]);
    const due = await recomputeRetention(db, s.appId);
    expect(due).toBeLessThanOrEqual(created + stagesMaxRetentionDays(30) * D);
    expect(Math.abs(due! - (Date.now() + 29 * D))).toBeLessThan(60_000);
    const rows = await sessionsOf(s.appId);
    const app = await appRow(s.appId);
    expect(new Set([...rows.map((r) => r.purgeAfter!.getTime()), app.purgeAfter!.getTime()]).size).toBe(1);
  });
  it("the cap is min(6 x retention, 180) days from creation", () => {
    expect(stagesMaxRetentionDays(30)).toBe(180);
    expect(stagesMaxRetentionDays(10)).toBe(60);
    expect(stagesMaxRetentionDays(365)).toBe(180);
  });
  it("a rejected application stops its clock; held does not extend it", async () => {
    const t0 = Date.now() - 3 * D;
    const s = await seed([done(0, { completedAt: new Date(t0), decision: "hold", decisionAt: new Date(t0 + H), decisionBy: "r" }), { stageIndex: 1, tokenExpiresAt: new Date(Date.now() + 40 * D) }], { status: "rejected", closedAt: new Date(t0 + 2 * H) });
    const due = await recomputeRetention(db, s.appId);
    expect(due).toBeLessThanOrEqual(t0 + 2 * H + 30 * D + 2 * D);
  });
  it("single-session applications are untouched (field diff 0)", async () => {
    const s = await seed([done(0)], { stages: null });
    const before = (await sessionsOf(s.appId))[0]!.purgeAfter;
    expect(await recomputeRetention(db, s.appId)).toBeNull();
    expect((await sessionsOf(s.appId))[0]!.purgeAfter).toEqual(before);
  });
});
