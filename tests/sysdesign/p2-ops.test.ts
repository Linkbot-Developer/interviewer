import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (importOriginal) => (await import("../helpers/next-request")).nextServer(await importOriginal<typeof import("next/server")>()));
vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

const hooks = vi.hoisted(() => ({ sweep: null as null | (() => Promise<number>) }));
vi.mock("@/lib/interview/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/interview/session")>();
  return { ...actual, sweepStale: (...args: Parameters<typeof actual.sweepStale>) => (hooks.sweep ? hooks.sweep() : actual.sweepStale(...args)) };
});

import type { Db } from "@/lib/db";
import { auditLog, candidates, rateLimits } from "@/lib/db/schema";
import { createInvite } from "@/lib/invite";
import { CANDIDATE_BUDGET_MS, MAINTENANCE_WINDOW_MS, maybeRunMaintenance, triggerMaintenance } from "@/lib/maintenance-trigger";
import { candidateRow } from "../helpers/app-db";
import { afterState } from "../helpers/next-request";
import { DAY, HOUR, db, email, lease, startedCandidate, useOpsDb } from "./p2-ops-fixture";

useOpsDb();

beforeEach(() => {
  hooks.sweep = null;
});

/** A started interview nobody has touched for 10 minutes, an invite past its deletion date, and an expired limiter row. */
async function seedWork() {
  const stale = await startedCandidate({ lastSeen: new Date(Date.now() - 10 * 60_000) });
  const { candidate: expired } = await createInvite(db, { jobId: "job1", name: "Old Invite", email: email(), ttlDays: 1, retentionDays: 1, now: new Date(Date.now() - 10 * DAY) });
  const oldKey = `old:${expired.id}`;
  await db.insert(rateLimits).values({ key: oldKey, count: 3, resetAt: new Date(Date.now() - HOUR) });
  return { staleId: stale.id, expiredId: expired.id, oldKey };
}

const limiterRows = (key: string) => db.select().from(rateLimits).where(eq(rateLimits.key, key));
const purgeCount = async () => (await db.select().from(auditLog)).filter((r) => r.action === "retention_purge").length;

describe("maintenance trigger", () => {
  it("runs the candidate-side cheap steps only: closes stale interviews and prunes limiter rows", async () => {
    const w = await seedWork();
    expect(await maybeRunMaintenance(db, "candidate")).toBe(true);
    expect((await candidateRow(db, w.staleId)).status).toBe("completed");
    expect(await limiterRows(w.oldKey)).toHaveLength(0);
    expect((await candidateRow(db, w.expiredId)).deletedAt).toBeNull();
  });

  it("runs the purge from recruiter traffic", async () => {
    const w = await seedWork();
    expect(await maybeRunMaintenance(db, "recruiter")).toBe(true);
    expect((await candidateRow(db, w.expiredId)).deletedAt).not.toBeNull();
    expect((await candidateRow(db, w.staleId)).status).toBe("started");
  });

  it("ten concurrent calls give exactly one run", async () => {
    const w = await seedWork();
    const before = await purgeCount();
    const results = await Promise.all(Array.from({ length: 10 }, () => maybeRunMaintenance(db, "recruiter")));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await candidateRow(db, w.expiredId)).deletedAt).not.toBeNull();
    expect((await purgeCount()) - before).toBe(1);
  });

  it("ten concurrent candidate-side calls give exactly one run", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => maybeRunMaintenance(db, "candidate")));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("runs again only once the window has passed, and the two sides hold separate leases", async () => {
    const now = new Date();
    expect(await maybeRunMaintenance(db, "candidate", { now })).toBe(true);
    expect(await maybeRunMaintenance(db, "candidate", { now: new Date(now.getTime() + MAINTENANCE_WINDOW_MS - 1) })).toBe(false);
    expect(await maybeRunMaintenance(db, "recruiter", { now })).toBe(true);
    expect(await maybeRunMaintenance(db, "candidate", { now: new Date(now.getTime() + MAINTENANCE_WINDOW_MS + 1) })).toBe(true);
    expect(await lease("candidate")).toHaveLength(1);
    expect(MAINTENANCE_WINDOW_MS).toBe(5 * 60_000);
  });

  it("detects a held lease with a read, not a write", async () => {
    await maybeRunMaintenance(db, "candidate");
    const writes = vi.spyOn(db, "insert");
    expect(await maybeRunMaintenance(db, "candidate")).toBe(false);
    expect(writes).not.toHaveBeenCalled();
  });

  it("never throws, even when the database fails", async () => {
    const broken = new Proxy({}, { get: () => () => { throw new Error("database is down"); } }) as unknown as Db;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(maybeRunMaintenance(broken, "candidate")).resolves.toBe(false);
    await expect(maybeRunMaintenance(broken, "recruiter")).resolves.toBe(false);
  });

  it("a failing step does not stop the others", async () => {
    const w = await seedWork();
    hooks.sweep = async () => {
      throw new Error("sweep exploded");
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await maybeRunMaintenance(db, "candidate")).toBe(true);
    expect(await limiterRows(w.oldKey)).toHaveLength(0);
  });

  it("stops waiting at the time budget and skips the steps after a hung one", async () => {
    const w = await seedWork();
    hooks.sweep = () => new Promise<number>(() => {});
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t0 = Date.now();
    expect(await maybeRunMaintenance(db, "candidate", { budgetMs: 80 })).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(await limiterRows(w.oldKey)).toHaveLength(1);
    expect(CANDIDATE_BUDGET_MS).toBe(20_000);
  });

  it("measures: the candidate-side run over 300 open interviews stays far inside the budget", async () => {
    const now = Date.now();
    await db.insert(candidates).values(
      Array.from({ length: 300 }, (_, i) => ({
        id: `bulk${i}`,
        jobId: "job1",
        name: "Bulk",
        email: `bulk${i}@example.com`,
        tokenHash: `bulkhash${i}`,
        tokenExpiresAt: new Date(now + DAY),
        status: "started" as const,
        startedAt: new Date(now - 60_000),
        lastSeenAt: new Date(now - 5_000),
        createdAt: new Date(now),
      })),
    );
    const t0 = performance.now();
    await maybeRunMaintenance(db, "candidate");
    const ms = Math.round(performance.now() - t0);
    console.log(`[p2-ops] candidate-side maintenance over 300 open interviews: ${ms} ms`);
    expect(ms).toBeLessThan(CANDIDATE_BUDGET_MS / 2);
    await db.update(candidates).set({ status: "completed" }).where(eq(candidates.name, "Bulk"));
  });

  it("triggerMaintenance only schedules work after the response, and tolerates being outside a request", async () => {
    triggerMaintenance("candidate");
    expect(afterState.callbacks).toHaveLength(1);
    expect(await lease("candidate")).toHaveLength(0);
    await afterState.callbacks[0]!();
    expect(await lease("candidate")).toHaveLength(1);
    afterState.throws = true;
    expect(() => triggerMaintenance("recruiter")).not.toThrow();
  });

  it("an error inside the scheduled callback is logged, not thrown", async () => {
    triggerMaintenance("candidate");
    vi.spyOn(db, "select").mockImplementation(() => {
      throw new Error("boom");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(Promise.resolve(afterState.callbacks[0]!())).resolves.toBeUndefined();
  });
});
