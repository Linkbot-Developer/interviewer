import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MIN_PAIRS,
  computeAgreement,
  iccFromMoments,
  iccMatrix,
  planPeriods,
  momentsOf,
  addMoments,
  quadraticWeightedKappa,
  type PairRow,
} from "@/lib/review/agreement";

const fixtures = JSON.parse(readFileSync(path.join(process.cwd(), ".mission/sysdesign/artifacts/p1-science/agreement-fixtures.json"), "utf8"));
const near = (actual: number | null, expected: number) => {
  expect(actual).not.toBeNull();
  expect(Math.abs((actual as number) - expected)).toBeLessThan(0.0005); // 3 decimals
};

describe("ICC(A,1) = ICC(2,1) and quadratic weighted kappa match the reference fixtures to 3 decimals", () => {
  it("Shrout & Fleiss 1979, 6 targets by 4 raters", () => {
    near(iccMatrix(fixtures.shrout_fleiss_1979.data), fixtures.shrout_fleiss_1979.icc_A_1);
  });

  it("two raters, 24 pairs: ICC from raw ratings and from moment sums agree with the reference", () => {
    const { a, b } = fixtures.two_rater_24_pairs;
    near(iccMatrix(a.map((x: number, i: number) => [x, b[i]])), fixtures.two_rater_24_pairs.icc_A_1);
    near(iccFromMoments(momentsOf(a.map((x: number, i: number) => [x, b[i]]))), fixtures.two_rater_24_pairs.icc_A_1);
    near(quadraticWeightedKappa(a, b), fixtures.two_rater_24_pairs.qwk);
  });

  it("edge cases: perfect agreement, a constant offset, and no variance", () => {
    const { perfect, constant_offset } = fixtures.edge_cases;
    near(iccFromMoments(momentsOf(perfect.a.map((x: number, i: number) => [x, perfect.b[i]]))), 1);
    near(quadraticWeightedKappa(perfect.a, perfect.b), 1);
    near(iccFromMoments(momentsOf(constant_offset.a.map((x: number, i: number) => [x, constant_offset.b[i]]))), constant_offset.icc_A_1);
    // No variance: undefined, never NaN and never 1.
    const flat = fixtures.edge_cases.no_variance;
    expect(iccFromMoments(momentsOf(flat.a.map((x: number, i: number) => [x, flat.b[i]])))).toBeNull();
    expect(iccMatrix(flat.a.map((x: number, i: number) => [x, flat.b[i]]))).toBeNull();
  });

  it("a hand-computed example: four targets rated (1,2) (2,2) (3,4) (5,4)", () => {
    // Worked by hand. n=4, k=2. Row means 1.5, 2, 3.5, 4.5; column means 2.75, 3; grand mean 2.875.
    // SSR = 2*((1.375)^2+(0.875)^2+(0.625)^2+(1.625)^2) = 2*(1.890625+0.765625+0.390625+2.640625) = 11.375 -> MSR = 11.375/3
    // SSC = 4*((0.125)^2+(0.125)^2) = 0.125 -> MSC = 0.125
    // SST = sum of squared deviations of the eight ratings (1,2,2,2,3,4,5,4) from 2.875 = 12.875
    // SSE = 12.875 - 11.375 - 0.125 = 1.375 -> MSE = 1.375/3 = 0.458333
    // ICC(2,1) = (MSR-MSE)/(MSR+MSE+2(MSC-MSE)/n) = (3.791667-0.458333)/(3.791667+0.458333+2*(0.125-0.458333)/4) = 3.333333/4.083333 = 40/49
    const pairs: [number, number][] = [[1, 2], [2, 2], [3, 4], [5, 4]];
    expect(iccFromMoments(momentsOf(pairs))).toBeCloseTo(40 / 49, 6);
    expect(iccMatrix(pairs)).toBeCloseTo(40 / 49, 6);
  });

  it("moment sums add up across periods", () => {
    const { a, b } = fixtures.two_rater_24_pairs;
    const pairs: [number, number][] = a.map((x: number, i: number) => [x, b[i]]);
    const whole = momentsOf(pairs);
    const merged = addMoments(momentsOf(pairs.slice(0, 9)), momentsOf(pairs.slice(9)));
    expect(merged).toEqual(whole);
  });
});

/** Small seeded generator for simulated studies. */
function rng(seed: number) {
  let s = seed >>> 0;
  const uniform = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
  return { uniform, normal };
}

/** n interviews, one competency, true ICC 0.44 with continuous scores (truth sd 0.6, rater noise to match). */
function study(seed: number, n: number): PairRow[] {
  const r = rng(seed);
  const sdT = 0.6;
  const sdE = Math.sqrt((sdT * sdT * (1 - 0.44)) / 0.44);
  return Array.from({ length: n }, (_, i) => {
    const t = 3 + sdT * r.normal();
    return { candidate: `c${i}`, competencyId: "k", first: t + sdE * r.normal(), second: t + sdE * r.normal(), ai: null };
  });
}

describe("computeAgreement", () => {
  it("returns insufficient data, not a number, below the stated minimum", () => {
    expect(MIN_PAIRS).toBeGreaterThanOrEqual(20);
    const out = computeAgreement(study(1, MIN_PAIRS - 1));
    const g = out.groups.find((x) => x.competencyId === "k")!;
    expect(g.icc).toEqual({ status: "insufficient_data", n: MIN_PAIRS - 1, minPairs: MIN_PAIRS });
    expect(g.qwk.status).toBe("insufficient_data");
  });

  it("returns an interval around the point estimate, and is repeatable with the same seed", () => {
    const rows = study(7, 100);
    const a = computeAgreement(rows);
    const b = computeAgreement(rows);
    expect(b).toEqual(a);
    const g = a.groups.find((x) => x.competencyId === "k")!;
    if (g.icc.status !== "ok") throw new Error("expected a number");
    expect(g.icc.low).toBeLessThan(g.icc.estimate);
    expect(g.icc.high).toBeGreaterThan(g.icc.estimate);
    expect(g.icc.n).toBe(100);
    // A different seed moves the interval but not the estimate.
    const c = computeAgreement(rows, { seed: "other" }).groups.find((x) => x.competencyId === "k")!.icc;
    if (c.status !== "ok") throw new Error("expected a number");
    expect(c.estimate).toBe(g.icc.estimate);
    expect(c.low).not.toBe(g.icc.low);
  });

  it("says undefined, not a number, when nobody varied", () => {
    const rows: PairRow[] = Array.from({ length: 40 }, (_, i) => ({ candidate: `c${i}`, competencyId: "k", first: 3, second: 3, ai: null }));
    expect(computeAgreement(rows).groups.find((x) => x.competencyId === "k")!.icc.status).toBe("undefined");
  });

  it("the 95% interval covers the true ICC (0.44) in at least 88% of simulated studies, and is about 0.16 wide each side at 100 pairs", () => {
    let covered = 0;
    let half = 0;
    const studies = 120;
    for (let s = 0; s < studies; s++) {
      const g = computeAgreement(study(1000 + s, 100), { resamples: 300, seed: `cov-${s}` }).groups.find((x) => x.competencyId === "k")!;
      if (g.icc.status !== "ok") throw new Error("expected a number");
      if (g.icc.low <= 0.44 && 0.44 <= g.icc.high) covered += 1;
      half += (g.icc.high - g.icc.low) / 2;
    }
    expect(covered / studies).toBeGreaterThanOrEqual(0.88);
    // The fixture file gives 0.16 for 100 pairs.
    expect(half / studies).toBeGreaterThan(fixtures["interval_half_width_icc_at_true_0.44"]["100"] - 0.04);
    expect(half / studies).toBeLessThan(fixtures["interval_half_width_icc_at_true_0.44"]["100"] + 0.04);
  });

  it("pools competencies by resampling whole interviews, and keeps per-competency groups", () => {
    const rows: PairRow[] = [];
    for (const k of ["a", "b"]) for (const r of study(k === "a" ? 11 : 12, 40)) rows.push({ ...r, competencyId: k });
    const out = computeAgreement(rows);
    expect(out.groups.map((g) => g.competencyId).sort()).toEqual(["*", "a", "b"]);
    const pooled = out.groups.find((g) => g.competencyId === "*")!;
    expect(pooled.nPairs).toBe(80);
    expect(pooled.nCandidates).toBe(40);
    // Candidate ids are the same across the two competencies, so one resampled interview brings both pairs.
    expect(pooled.icc.status).toBe("ok");
  });

  it("reports percent identical, percent within one, and the signed AI-minus-first difference with an interval", () => {
    const rows: PairRow[] = Array.from({ length: 60 }, (_, i) => ({ candidate: `c${i}`, competencyId: "k", first: 1 + (i % 5), second: 1 + ((i + (i % 3 === 0 ? 1 : 0)) % 5), ai: Math.min(5, 1 + (i % 5) + 1) }));
    const g = computeAgreement(rows).groups.find((x) => x.competencyId === "k")!;
    expect(g.pctIdentical).toBeGreaterThan(0.5);
    expect(g.pctWithinOne).toBeGreaterThan(g.pctIdentical!);
    if (g.aiMinusFirst.status !== "ok") throw new Error("expected a number");
    expect(g.aiMinusFirst.estimate).toBeGreaterThan(0.7); // AI is one above the first rater except at the top of the scale
    expect(g.aiMinusFirst.low).toBeLessThanOrEqual(g.aiMinusFirst.estimate);
    expect(g.aiMinusFirst.n).toBe(60);
  });

  it("AI-minus-first needs only a first rating and an AI score, not a second rating", () => {
    const rows: PairRow[] = Array.from({ length: 40 }, (_, i) => ({ candidate: `c${i}`, competencyId: "k", first: 3, second: null, ai: 4 }));
    const g = computeAgreement(rows).groups.find((x) => x.competencyId === "k")!;
    expect(g.icc).toEqual({ status: "insufficient_data", n: 0, minPairs: MIN_PAIRS });
    expect(g.aiMinusFirst.status).toBe("ok");
  });
});

describe("planPeriods (small cells are merged forward, and the tail is carried, before anything is stored)", () => {
  const m = (n: number) => momentsOf(Array.from({ length: n }, (_, i) => [1 + (i % 5), 1 + ((i + 1) % 5)] as [number, number]));

  it("merges a period with fewer than 5 pairs into the next one until the total reaches 5", () => {
    const out = planPeriods([{ month: "2026-09", m: m(2) }, { month: "2026-10", m: m(4) }, { month: "2026-11", m: m(7) }]);
    expect(out.periods.map((p) => [p.start, p.end, p.m.n])).toEqual([["2026-09", "2026-10", 6], ["2026-11", "2026-11", 7]]);
    expect(out.carry).toBeNull();
  });

  it("keeps a period of 5 or more on its own", () => {
    const out = planPeriods([{ month: "2026-09", m: m(5) }, { month: "2026-10", m: m(9) }]);
    expect(out.periods.map((p) => [p.start, p.end, p.m.n])).toEqual([["2026-09", "2026-09", 5], ["2026-10", "2026-10", 9]]);
  });

  it("carries a small last period forward instead of folding it into one that is already final; a total under 5 is all carry", () => {
    const tail = planPeriods([{ month: "2026-09", m: m(6) }, { month: "2026-10", m: m(3) }]);
    expect(tail.periods.map((p) => [p.start, p.end, p.m.n])).toEqual([["2026-09", "2026-09", 6]]);
    expect([tail.carry!.start, tail.carry!.end, tail.carry!.m.n]).toEqual(["2026-10", "2026-10", 3]);
    const small = planPeriods([{ month: "2026-09", m: m(2) }, { month: "2026-10", m: m(2) }]);
    expect(small.periods).toEqual([]);
    expect([small.carry!.start, small.carry!.end, small.carry!.m.n]).toEqual(["2026-09", "2026-10", 4]);
  });

  it("takes a carried item that already spans months, and sorts by month", () => {
    const out = planPeriods([{ month: "2026-11", m: m(2) }, { month: "2026-09", end: "2026-10", m: m(3) }]);
    expect(out.periods.map((p) => [p.start, p.end, p.m.n])).toEqual([["2026-09", "2026-11", 5]]);
  });
});

/** n interviews, six competencies whose average scores differ, each competency's own ICC about 0.44. */
function sixCompetencies(n: number, seed: number): PairRow[] {
  const r = rng(seed);
  const means = [2.4, 2.7, 3.0, 3.3, 3.6, 3.9];
  const sdT = 0.6;
  const sdE = Math.sqrt((sdT * sdT * (1 - 0.44)) / 0.44);
  const rows: PairRow[] = [];
  for (let i = 0; i < n; i++) {
    means.forEach((mu, k) => {
      const t = mu + sdT * r.normal();
      rows.push({ candidate: `c${i}`, competencyId: `k${k}`, first: t + sdE * r.normal(), second: t + sdE * r.normal(), ai: null });
    });
  }
  return rows;
}

describe("the pooled '*' row (Science R7S-2)", () => {
  it("is insufficient_data with 5 interviews, even though 6 competencies make 30 pairs", () => {
    const star = computeAgreement(sixCompetencies(5, 3)).groups.find((g) => g.competencyId === "*")!;
    expect(star.nPairs).toBe(30);
    expect(star.icc.status).toBe("insufficient_data");
    expect(star.qwk.status).toBe("insufficient_data");
    expect(star.pctIdentical).not.toBeNull(); // 30 pairs is enough for a share
    const one = computeAgreement(sixCompetencies(5, 3)).groups.find((g) => g.competencyId === "k0")!;
    expect(one.icc.status).toBe("insufficient_data"); // 5 pairs for a competency
  });

  it("is the mean of the per-competency ICCs, not one ICC over all pairs: competency means that differ do not inflate it", () => {
    const rows = sixCompetencies(60, 21);
    const out = computeAgreement(rows, { resamples: 200 });
    const own = out.groups.filter((g) => g.competencyId !== "*").map((g) => (g.icc.status === "ok" ? g.icc.estimate : NaN));
    expect(own.every(Number.isFinite)).toBe(true);
    const star = out.groups.find((g) => g.competencyId === "*")!;
    if (star.icc.status !== "ok") throw new Error(JSON.stringify(star.icc));
    expect(star.icc.estimate).toBeCloseTo(own.reduce((s, v) => s + v, 0) / own.length, 9);
    expect(star.icc.estimate).toBeLessThanOrEqual(Math.max(...own)); // it must not exceed every competency's own ICC
    // One ICC over all the pairs would be inflated by the differing means.
    const naive = iccFromMoments(momentsOf(rows.map((r) => [r.first, r.second!] as [number, number])))!;
    expect(naive).toBeGreaterThan(Math.max(...own));
    expect(star.icc.low).toBeLessThan(star.icc.estimate);
    expect(star.icc.high).toBeGreaterThan(star.icc.estimate);
  });
});

describe("interval gate and coverage at the minimum", () => {
  it("an interval needs 30 interviews, not 30 pairs: AI-minus-first from 6 competencies of 5 interviews is insufficient", () => {
    const rows = sixCompetencies(5, 4).map((r) => ({ ...r, ai: 4 }));
    expect(computeAgreement(rows).groups.find((g) => g.competencyId === "*")!.aiMinusFirst.status).toBe("insufficient_data");
  });

  it("with integer scores the 95% interval at 30 pairs still covers the true ICC (0.44) in at least 85% of 150 studies", () => {
    let covered = 0;
    const studies = 150;
    for (let s = 0; s < studies; s++) {
      const r = rng(5000 + s);
      const rows: PairRow[] = Array.from({ length: 30 }, (_, i) => {
        const t = 3 + 0.9 * r.normal();
        const rate = () => Math.min(5, Math.max(1, Math.round(t + 0.95 * r.normal())));
        return { candidate: `c${i}`, competencyId: "k", first: rate(), second: rate(), ai: null };
      });
      const g = computeAgreement(rows, { resamples: 400, seed: `int-${s}` }).groups.find((x) => x.competencyId === "k")!;
      if (g.icc.status === "ok" && g.icc.low <= 0.44 && 0.44 <= g.icc.high) covered += 1;
    }
    expect(covered / studies).toBeGreaterThanOrEqual(0.85);
  });
});
