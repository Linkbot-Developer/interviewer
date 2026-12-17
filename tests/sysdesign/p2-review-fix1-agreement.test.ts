import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());

import { agreementSnapshots, candidates, ratings } from "@/lib/db/schema";
import { deleteCandidateData } from "@/lib/retention";
import { GET as agreementRoute } from "@/app/api/review/agreement/route";
import { REPORT_CACHE_MS, buildAgreementReport, cachedAgreementReport, resetAgreementCache, writeSnapshots } from "@/lib/review/agreement-report";
import { collectPairs } from "@/lib/review/agreement-pairs";
import { MIN_PAIRS, addMoments, computeAgreement, iccFromMoments, interviewsNeeded, momentsOf, planPeriods, type PairRow } from "@/lib/review/agreement";
import { iccInterval } from "@/lib/review/icc-interval";
import { SECOND_RATING_SHARE } from "@/lib/review/second-rating";
import { REVIEW_PAGES_LIVE_AT, reviewGates } from "@/lib/review/visibility";
import { ENV_EMAIL, NOW, clearLedger, compIds, db, ledgerPair, month, shut, signInAs, useReviewDb } from "./p2-review-fix1-fixture";

useReviewDb();

const agreementCsv = async () => {
  await signInAs(ENV_EMAIL, null);
  return (await agreementRoute()).text();
};

describe("item 1: nothing counts until the review pages are live", () => {
  it("ships with the review pages live (set 2026-12-14, after uiux f2/f3)", () => {
    expect(REVIEW_PAGES_LIVE_AT).toBeInstanceOf(Date);
  });

  it("while unset, collectPairs returns no pairs, writeSnapshots writes nothing, and the CSV says why", async () => {
    await clearLedger();
    for (let i = 0; i < 6; i++) await ledgerPair("jobR", 9, 1 + (i % 5), 2 + (i % 4));
    shut();
    const got = await collectPairs(db);
    expect(got.rows).toHaveLength(0);
    expect(got.gated).toBe(true);
    expect(await writeSnapshots(db, NOW)).toBe(0);
    expect(await db.select().from(agreementSnapshots)).toHaveLength(0);
    expect(await agreementCsv()).toMatch(/review pages do not yet record/i);
  });

  it("once set, ratings created before it are excluded and counted", async () => {
    await clearLedger();
    for (let i = 0; i < 3; i++) await ledgerPair("jobR", 9, 3, 3);
    for (let i = 0; i < 4; i++) await ledgerPair("jobR", 11, 3, 4);
    reviewGates.liveAt = new Date(Date.UTC(2026, 9, 1));
    const got = await collectPairs(db);
    expect(got.gated).toBe(false);
    expect(got.rows.filter((r) => r.second !== null)).toHaveLength(4);
    expect(got.excludedBeforeLive).toBeGreaterThanOrEqual(6);
  });
});

describe("item 4 and 5: the agreement endpoint", () => {
  it("GET does not write snapshots", async () => {
    await clearLedger();
    for (let i = 0; i < 6; i++) await ledgerPair("jobR", 9, 1 + (i % 5), 2 + (i % 4));
    await signInAs(ENV_EMAIL, null);
    expect((await agreementRoute()).status).toBe(200);
    expect(await db.select().from(agreementSnapshots)).toHaveLength(0);
    await writeSnapshots(db, NOW);
    expect((await db.select().from(agreementSnapshots)).length).toBeGreaterThan(0);
  });

  it("percent_identical and percent_within_one are null below the minimum pairs", () => {
    const rows = (n: number): PairRow[] => Array.from({ length: n }, (_, i) => ({ candidate: `c${i}`, competencyId: "k", first: 3, second: 3, ai: null }));
    const few = computeAgreement(rows(MIN_PAIRS - 1)).groups.find((g) => g.competencyId === "k")!;
    expect(few.pctIdentical).toBeNull();
    expect(few.pctWithinOne).toBeNull();
    const enough = computeAgreement(rows(MIN_PAIRS)).groups.find((g) => g.competencyId === "k")!;
    expect(enough.pctIdentical).toBe(1);
  });

  it("the report is cached for five minutes per process, then rebuilt", async () => {
    await clearLedger();
    const a = await cachedAgreementReport(db, NOW);
    await ledgerPair("jobR", 9, 3, 3);
    const same = await cachedAgreementReport(db, new Date(NOW.getTime() + 60_000));
    expect(same).toBe(a);
    const later = await cachedAgreementReport(db, new Date(NOW.getTime() + REPORT_CACHE_MS + 1));
    expect(later).not.toBe(a);
    expect(REPORT_CACHE_MS).toBe(5 * 60 * 1000);
  });

  it("the AI-minus-first figure comes only from Assisted jobs, so one more Rate first interview cannot reveal an AI score", async () => {
    await clearLedger();
    await ledgerPair("jobR", 9, 3, 3, 5);
    await ledgerPair("jobS", 9, 3, 3, 5);
    const { rows } = await collectPairs(db);
    const byJob = await db.select({ id: candidates.id, job: candidates.jobId }).from(candidates);
    const jobOf = new Map(byJob.map((x) => [x.id, x.job]));
    expect(rows.filter((r) => jobOf.get(r.candidate) === "jobR").every((r) => r.ai === null)).toBe(true);
    expect(rows.filter((r) => jobOf.get(r.candidate) === "jobS").every((r) => r.ai === 5)).toBe(true);
  });
});

describe("item 3: pooled report, carry rows, expected volume", () => {
  const pairsFor = (n: number, shift: number): [number, number][] => Array.from({ length: n }, (_, i) => [1 + ((i + shift) % 5), 1 + ((i * 2 + shift) % 5)] as [number, number]);

  it("pools stored periods with months not yet stored, from the moment sums, and lists the periods", async () => {
    await clearLedger();
    const stored = pairsFor(40, 0);
    const m = momentsOf(stored);
    for (const comp of ["*", compIds[0]!]) {
      await db.insert(agreementSnapshots).values({ id: `s-${comp}`, periodStart: "2026-08", periodEnd: "2026-08", competencyId: comp, statistic: "icc_2_1", nPairs: m.n, raters: 2, sa: m.sa, sb: m.sb, saa: m.saa, sbb: m.sbb, sab: m.sab, estimate: null, ciLow: null, ciHigh: null, retentionDays: 30, createdAt: month(9, 1) });
    }
    const live = pairsFor(12, 3);
    for (const [a, b] of live) await ledgerPair("jobR", 10, a, b);
    for (const [a, b] of pairsFor(3, 1)) await ledgerPair("jobR", 8, a, b);
    const report = await buildAgreementReport(db);
    const g = report.groups.find((x) => x.competencyId === compIds[0])!;
    if (g.icc.status !== "ok") throw new Error(JSON.stringify(g.icc));
    expect(g.icc.n).toBe(52);
    expect(g.icc.estimate).toBeCloseTo(iccFromMoments(addMoments(m, momentsOf(live)))!, 9);
    expect(g.icc.low).toBeLessThan(g.icc.estimate);
    expect(g.icc.high).toBeGreaterThan(g.icc.estimate);
    const periods = report.periods.filter((p) => p.competencyId === compIds[0] && p.statistic === "icc_2_1");
    expect(periods.map((p) => [p.start, p.end, p.n, p.stored])).toEqual([["2026-08", "2026-08", 40, true], ["2026-10", "2026-10", 12, false]]);
    expect(periods.every((p) => p.n >= 5)).toBe(true);
    resetAgreementCache();
    const text = await agreementCsv();
    expect(text).toMatch(/Periods pooled/);
    expect(text).toMatch(/2026-08,2026-08,40/);
  });

  it("a closed month under 5 pairs is carried, not dropped, and written once the total reaches 5, even after erasure", async () => {
    await clearLedger();
    const ids: string[] = [];
    for (const [a, b] of pairsFor(3, 0)) ids.push((await ledgerPair("jobR", 9, a, b)).id);
    expect(await writeSnapshots(db, NOW)).toBe(0);
    const carry = (await db.select().from(agreementSnapshots)).filter((x) => x.statistic.endsWith(":carry"));
    expect(carry.length).toBeGreaterThan(0);
    expect(carry.every((x) => x.nPairs === 3)).toBe(true);
    expect(JSON.stringify(carry)).not.toContain("cand");
    for (const id of ids) await deleteCandidateData(db, id, "system", "retention period elapsed", false);
    expect(await db.select().from(ratings)).toHaveLength(0);
    for (const [a, b] of pairsFor(3, 2)) await ledgerPair("jobR", 10, a, b);
    expect(await writeSnapshots(db, NOW)).toBeGreaterThan(0);
    const rows = await db.select().from(agreementSnapshots);
    const icc = rows.filter((x) => x.competencyId === compIds[0] && x.statistic === "icc_2_1");
    expect(icc.map((x) => [x.periodStart, x.periodEnd, x.nPairs])).toEqual([["2026-09", "2026-10", 6]]);
    expect(rows.filter((x) => x.statistic.endsWith(":carry") && x.competencyId === compIds[0])).toHaveLength(0);
    expect(await writeSnapshots(db, NOW)).toBe(0);
    resetAgreementCache();
    const rep = await buildAgreementReport(db);
    expect(rep.periods.every((p) => p.n >= 5 && !p.statistic.includes("carry"))).toBe(true);
  });

  it("planPeriods carries a small tail forward instead of dropping or folding it", () => {
    const m = (n: number) => momentsOf(pairsFor(n, 0));
    const out = planPeriods([{ month: "2026-09", m: m(2) }, { month: "2026-10", m: m(4) }, { month: "2026-11", m: m(7) }, { month: "2026-12", m: m(3) }]);
    expect(out.periods.map((p) => [p.start, p.end, p.m.n])).toEqual([["2026-09", "2026-10", 6], ["2026-11", "2026-11", 7]]);
    expect(out.carry && [out.carry.start, out.carry.end, out.carry.m.n]).toEqual(["2026-12", "2026-12", 3]);
    expect(planPeriods([{ month: "2026-09", m: m(5) }]).carry).toBeNull();
  });

  it("states how many interviews a retention window must hold before numbers appear, from the constants", async () => {
    expect(interviewsNeeded(30, 0.2)).toBe(150);
    expect(interviewsNeeded(30, 0.25)).toBe(120);
    await clearLedger();
    const rep = await buildAgreementReport(db);
    expect(rep.interviewsNeeded).toBe(Math.ceil(MIN_PAIRS / SECOND_RATING_SHARE));
    expect(rep.note).toMatch(/150 interviews/);
    expect(rep.note).toMatch(/30 days/);
  });

  it("the analytic interval matches the published Shrout and Fleiss example (ICC(2,1) about 0.29, 0.02 to 0.76)", () => {
    const data = [[9, 2, 5, 8], [6, 1, 3, 2], [8, 4, 6, 8], [7, 1, 2, 6], [10, 5, 6, 9], [6, 2, 4, 7]];
    const n = 6, k = 4;
    const all = data.flat();
    const gm = all.reduce((s, x) => s + x, 0) / all.length;
    const rowM = data.map((r) => r.reduce((s, x) => s + x, 0) / k);
    const colM = [0, 1, 2, 3].map((j) => data.reduce((s, r) => s + r[j]!, 0) / n);
    const sst = all.reduce((s, x) => s + (x - gm) ** 2, 0);
    const ssr = k * rowM.reduce((s, x) => s + (x - gm) ** 2, 0);
    const ssc = n * colM.reduce((s, x) => s + (x - gm) ** 2, 0);
    const out = iccInterval({ n, k, msr: ssr / (n - 1), msc: ssc / (k - 1), mse: (sst - ssr - ssc) / ((n - 1) * (k - 1)) });
    expect(out!.estimate).toBeCloseTo(0.29, 2);
    expect(out!.low).toBeCloseTo(0.02, 1);
    expect(out!.high).toBeCloseTo(0.76, 1);
  });
});
