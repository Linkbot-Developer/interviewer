import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { GET as agreementRoute } from "@/app/api/review/agreement/route";
import { agreementSnapshots, candidates, rateLimits, ratings, reports } from "@/lib/db/schema";
import { createInvite } from "@/lib/invite";
import { maybeRunMaintenance } from "@/lib/maintenance-trigger";
import { runMaintenance } from "@/lib/maintenance";
import { iccFromMoments } from "@/lib/review/agreement";
import { buildAgreementReport, writeSnapshots } from "@/lib/review/agreement-report";
import { collectPairs } from "@/lib/review/agreement-pairs";
import { secondRatingQueue } from "@/lib/review/queue";
import { jar } from "../helpers/next-request";
import { ENV_EMAIL, compIds, db, drawnCandidate, insertJob, rateAll, ratingsOf, report, signInAs, t0, useReviewDb, userA, viewerA, viewerB } from "./p2-review-fixture";

useReviewDb("p2-review-snapshots");

describe("agreement report from the ledger", () => {
  const month = (m: number, day = 10) => new Date(Date.UTC(2026, m - 1, day, 12));
  const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const T = (id: string, competencyId: string, role: "first" | "second", raterEmail: string, score: number | null, createdAt: Date, sawAiAt: Date | null = null) =>
    ({ id: `${id}-${competencyId}-${role}-${createdAt.getTime()}`, candidateId: id, jobId: "jobG", competencyId, score, raterEmail, raterUserId: null, role, sawAiAt, createdAt }) as const;

  beforeAll(async () => {
    await insertJob("jobG", { reviewMode: "assisted" });
  });

  /** A completed interview on jobG whose first, second and AI scores on the first competency are written straight into the ledger, in month m. */
  async function ledgerCandidate(i: number, m: number, first: number, second: number | null, ai: number | null, extra: (typeof ratings.$inferInsert)[] = []) {
    const { candidate } = await createInvite(db, { jobId: "jobG", name: `Led ${i}`, email: `led${i}@example.com`, ttlDays: 7, now: t0 });
    await db.update(candidates).set({ status: "completed" }).where(eq(candidates.id, candidate.id));
    if (ai !== null) await db.insert(reports).values({ candidateId: candidate.id, report: { ...report(), competencies: report().competencies.map((c) => ({ ...c, score: ai })) }, source: "test-model", createdAt: t0 });
    const k = compIds[0]!;
    await db.insert(ratings).values([T(candidate.id, k, "first", "first@example.com", first, month(m)), ...(second === null ? [] : [T(candidate.id, k, "second", "second@example.com", second, month(m, 11))]), ...extra.map((x) => ({ ...x, candidateId: candidate.id }))]);
    return candidate;
  }

  it("uses each rater's latest rating saved before they saw AI numbers, and counts the later ones as excluded", async () => {
    const before = (await collectPairs(db)).rows.length;
    const c = await ledgerCandidate(1, 9, 2, 3, 4, [
      T("x", compIds[0]!, "first", "first@example.com", 3, month(9, 12)),
      T("x", compIds[0]!, "first", "first@example.com", 5, month(9, 13), month(9, 12)),
    ]);
    const { rows, excludedAfterExposure } = await collectPairs(db);
    const mine = rows.filter((r) => r.candidate === c.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ competencyId: compIds[0], first: 3, second: 3, ai: 4 });
    expect(rows.length).toBe(before + 1);
    expect(excludedAfterExposure).toBeGreaterThanOrEqual(1);
  });

  it("a rating saved after the rater saw the AI never counts, even if it is the only one", async () => {
    const c = await ledgerCandidate(2, 9, 2, 3, 4);
    await db.delete(ratings).where(eq(ratings.candidateId, c.id));
    await db.insert(ratings).values(T(c.id, compIds[0]!, "first", "first@example.com", 4, month(9), month(9, 9)));
    const { rows } = await collectPairs(db);
    expect(rows.filter((r) => r.candidate === c.id)).toHaveLength(0);
  });

  it("builds the report: below the minimum it says insufficient data, with the rolling-window note", async () => {
    const report = await buildAgreementReport(db);
    const pooled = report.groups.find((g) => g.competencyId === "*")!;
    expect(pooled.icc.status).toBe("insufficient_data");
    expect(report.retentionDays).toBeGreaterThan(0);
    expect(report.note).toMatch(/rolling window/);
  });

  it("writes monthly moment snapshots for closed months only, merged to at least 5 pairs, without any candidate id or text", async () => {
    for (let i = 0; i < 6; i++) await ledgerCandidate(10 + i, 9, 1 + (i % 5), 1 + ((i + 1) % 5), 3);
    for (let i = 0; i < 3; i++) await ledgerCandidate(20 + i, 10, 2 + (i % 3), 2 + (i % 2), 3);
    for (let i = 0; i < 4; i++) await ledgerCandidate(30 + i, 11, 3, 3 + (i % 2), 3);
    for (let i = 0; i < 2; i++) await ledgerCandidate(40 + i, 12, 3, 4, 3);
    const now = new Date("2026-12-14T00:00:00Z");
    await db.delete(agreementSnapshots);
    await writeSnapshots(db, now);
    const snaps = await db.select().from(agreementSnapshots);
    expect(snaps.length).toBeGreaterThan(0);
    const icc = snaps.filter((x) => x.competencyId === compIds[0] && x.statistic === "icc_2_1").sort((a, b) => a.periodStart.localeCompare(b.periodStart));
    expect(icc.every((x) => x.nPairs >= 5)).toBe(true);
    expect(icc.every((x) => x.periodEnd < "2026-12")).toBe(true);
    const closedPairs = (await collectPairs(db)).rows.filter((r) => r.competencyId === compIds[0] && r.second !== null && r.at < new Date("2026-12-01T00:00:00Z")).length;
    expect(icc.reduce((sum, x) => sum + x.nPairs, 0)).toBe(closedPairs);
    const dump = JSON.stringify(snaps);
    expect(dump).not.toContain("@example.com");
    for (const x of snaps) expect(Object.keys(x).sort()).toEqual(["ciHigh", "ciLow", "competencyId", "createdAt", "estimate", "id", "nPairs", "periodEnd", "periodStart", "raters", "retentionDays", "sa", "saa", "sab", "sb", "sbb", "statistic"].sort());
    const before = await db.select().from(agreementSnapshots);
    await writeSnapshots(db, now);
    expect(await db.select().from(agreementSnapshots)).toEqual(before);
  });

  it("snapshot moment sums reproduce the figures: ICC from the stored sums equals ICC from the pairs", async () => {
    const rows = await db.select().from(agreementSnapshots);
    const one = rows.find((x) => x.competencyId === compIds[0] && x.statistic === "icc_2_1")!;
    const { rows: pairs } = await collectPairs(db);
    const inPeriod = pairs.filter((r) => r.competencyId === compIds[0] && r.second !== null && monthKey(r.at) >= one.periodStart && monthKey(r.at) <= one.periodEnd);
    expect(inPeriod.length).toBe(one.nPairs);
    const sum = (f: (r: (typeof inPeriod)[number]) => number) => inPeriod.reduce((s, r) => s + f(r), 0);
    const direct = iccFromMoments({ n: inPeriod.length, sa: sum((r) => r.first), sb: sum((r) => r.second!), saa: sum((r) => r.first ** 2), sbb: sum((r) => r.second! ** 2), sab: sum((r) => r.first * r.second!) });
    const stored = iccFromMoments({ n: one.nPairs, sa: one.sa, sb: one.sb, saa: one.saa, sbb: one.sbb, sab: one.sab });
    expect(stored).toBeCloseTo(direct as number, 9);
  });

  it("the CSV route: signed-out 401, recruiter 403, administrator gets a no-store CSV with the window note", async () => {
    jar.clear();
    expect((await agreementRoute()).status).toBe(401);
    await signInAs(userA.email, userA.id);
    expect((await agreementRoute()).status).toBe(403);
    await signInAs(ENV_EMAIL, null);
    const res = await agreementRoute();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Content-Type")).toMatch(/text\/csv/);
    const text = await res.text();
    expect(text).toMatch(/rolling window/);
    expect(text).toMatch(/icc_2_1/);
    expect(text).toMatch(/ai_minus_first/);
    expect(text).not.toContain("@example.com");
  });

  it("the second-rating queue lists requested interviews to someone who did not rate them first, and nothing from the first rater", async () => {
    const c = await drawnCandidate();
    await signInAs(userA.email, userA.id);
    await rateAll(c.id, "2");
    const forB = await secondRatingQueue(db, viewerB());
    const item = forB.find((q) => q.candidateId === c.id)!;
    expect(item).toBeTruthy();
    expect(Object.keys(item).sort()).toEqual(["candidateId", "candidateName", "completedAt", "jobId", "jobTitle"]);
    expect((await secondRatingQueue(db, viewerA())).some((q) => q.candidateId === c.id)).toBe(false);
  });

  describe("snapshots are written by maintenance, without the CSV route", () => {
    const NOW = new Date("2026-12-14T10:00:00Z");
    const freeLease = () => db.delete(rateLimits).where(eq(rateLimits.key, "maintenance:lease:recruiter"));

    it("the recruiter step writes every closed month once, and nothing for the open month", async () => {
      await db.delete(agreementSnapshots);
      await freeLease();
      expect(await maybeRunMaintenance(db, "recruiter", { now: NOW })).toBe(true);
      const first = await db.select().from(agreementSnapshots);
      expect(first.length).toBeGreaterThan(0);
      expect(first.every((x) => x.periodEnd < "2026-12")).toBe(true);
      expect(first.some((x) => x.competencyId === compIds[0] && x.statistic === "icc_2_1" && x.nPairs >= 5)).toBe(true);
      await freeLease();
      expect(await maybeRunMaintenance(db, "recruiter", { now: new Date(NOW.getTime() + 60 * 60 * 1000) })).toBe(true);
      expect(await db.select().from(agreementSnapshots)).toEqual(first);
    });

    it("the daily runMaintenance writes them too", async () => {
      await db.delete(agreementSnapshots);
      await runMaintenance(db, "system", NOW);
      const rows = await db.select().from(agreementSnapshots);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((x) => x.periodEnd < "2026-12")).toBe(true);
      await runMaintenance(db, "system", NOW);
      expect(await db.select().from(agreementSnapshots)).toEqual(rows);
    });

    it("snapshots are taken before the purge, so a month's ratings are kept as sums when erasure removes them", async () => {
      await db.delete(agreementSnapshots);
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const c = await ledgerCandidate(60 + i, 8, 1 + (i % 5), 2 + (i % 4), null);
        await db.update(candidates).set({ purgeAfter: new Date("2026-12-01T00:00:00Z") }).where(eq(candidates.id, c.id));
        ids.push(c.id);
      }
      await freeLease();
      expect(await maybeRunMaintenance(db, "recruiter", { now: NOW })).toBe(true);
      for (const id of ids) expect(await ratingsOf(id)).toHaveLength(0);
      const aug = (await db.select().from(agreementSnapshots)).filter((x) => x.periodStart === "2026-08" && x.competencyId === compIds[0] && x.statistic === "icc_2_1");
      expect(aug).toHaveLength(1);
      expect(aug[0]!.nPairs).toBe(5);
      expect(JSON.stringify(aug)).not.toContain(ids[0]!);
    });
  });
});
