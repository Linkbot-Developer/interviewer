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
import { mulberry32 } from "../helpers/rng";

const fixtures = JSON.parse(readFileSync(path.join(process.cwd(), ".mission/sysdesign/artifacts/p1-science/agreement-fixtures.json"), "utf8"));
const near = (actual: number | null, expected: number) => {
  expect(actual).not.toBeNull();
  expect(Math.abs((actual as number) - expected)).toBeLessThan(0.0005);
};
const zip = (a: number[], b: number[]) => a.map((x, i) => [x, b[i]!] as [number, number]);
const group = (out: ReturnType<typeof computeAgreement>, competencyId = "k") => out.groups.find((g) => g.competencyId === competencyId)!;

describe("ICC(A,1) = ICC(2,1) and quadratic weighted kappa match the reference fixtures to 3 decimals", () => {
  it("Shrout & Fleiss 1979, 6 targets by 4 raters", () => {
    near(iccMatrix(fixtures.shrout_fleiss_1979.data), fixtures.shrout_fleiss_1979.icc_A_1);
  });

  it("two raters, 24 pairs: ICC from raw ratings and from moment sums agree with the reference", () => {
    const { a, b } = fixtures.two_rater_24_pairs;
    near(iccMatrix(zip(a, b)), fixtures.two_rater_24_pairs.icc_A_1);
    near(iccFromMoments(momentsOf(zip(a, b))), fixtures.two_rater_24_pairs.icc_A_1);
    near(quadraticWeightedKappa(a, b), fixtures.two_rater_24_pairs.qwk);
  });

  it("edge cases: perfect agreement, a constant offset, and no variance", () => {
    const { perfect, constant_offset } = fixtures.edge_cases;
    near(iccFromMoments(momentsOf(zip(perfect.a, perfect.b))), 1);
    near(quadraticWeightedKappa(perfect.a, perfect.b), 1);
    near(iccFromMoments(momentsOf(zip(constant_offset.a, constant_offset.b))), constant_offset.icc_A_1);
    const flat = fixtures.edge_cases.no_variance;
    expect(iccFromMoments(momentsOf(zip(flat.a, flat.b)))).toBeNull();
    expect(iccMatrix(zip(flat.a, flat.b))).toBeNull();
  });

  it("a hand-computed example: four targets rated (1,2) (2,2) (3,4) (5,4)", () => {
    const pairs: [number, number][] = [[1, 2], [2, 2], [3, 4], [5, 4]];
    expect(iccFromMoments(momentsOf(pairs))).toBeCloseTo(40 / 49, 6);
    expect(iccMatrix(pairs)).toBeCloseTo(40 / 49, 6);
  });

  it("moment sums add up across periods", () => {
    const { a, b } = fixtures.two_rater_24_pairs;
    const pairs = zip(a, b);
    const whole = momentsOf(pairs);
    const merged = addMoments(momentsOf(pairs.slice(0, 9)), momentsOf(pairs.slice(9)));
    expect(merged).toEqual(whole);
  });
});

/** A seeded standard normal generator (Box-Muller over mulberry32). */
function normals(seed: number) {
  const uniform = mulberry32(seed);
  return () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
}

const SD_TRUTH = 0.6;
const SD_NOISE = Math.sqrt((SD_TRUTH * SD_TRUTH * (1 - 0.44)) / 0.44);

/** n interviews, one competency, true ICC 0.44 with continuous scores. */
function study(seed: number, n: number): PairRow[] {
  const normal = normals(seed);
  return Array.from({ length: n }, (_, i) => {
    const t = 3 + SD_TRUTH * normal();
    return { candidate: `c${i}`, competencyId: "k", first: t + SD_NOISE * normal(), second: t + SD_NOISE * normal(), ai: null };
  });
}

describe("computeAgreement", () => {
  it("returns insufficient data, not a number, below the stated minimum", () => {
    expect(MIN_PAIRS).toBeGreaterThanOrEqual(20);
    const g = group(computeAgreement(study(1, MIN_PAIRS - 1)));
    expect(g.icc).toEqual({ status: "insufficient_data", n: MIN_PAIRS - 1, minPairs: MIN_PAIRS });
    expect(g.qwk.status).toBe("insufficient_data");
  });

  it("returns an interval around the point estimate, and is repeatable with the same seed", () => {
    const rows = study(7, 100);
    const a = computeAgreement(rows);
    const b = computeAgreement(rows);
    expect(b).toEqual(a);
    const g = group(a);
    if (g.icc.status !== "ok") throw new Error("expected a number");
    expect(g.icc.low).toBeLessThan(g.icc.estimate);
    expect(g.icc.high).toBeGreaterThan(g.icc.estimate);
    expect(g.icc.n).toBe(100);
    const c = group(computeAgreement(rows, { seed: "other" })).icc;
    if (c.status !== "ok") throw new Error("expected a number");
    expect(c.estimate).toBe(g.icc.estimate);
    expect(c.low).not.toBe(g.icc.low);
  });

  it("says undefined, not a number, when nobody varied", () => {
    const rows: PairRow[] = Array.from({ length: 40 }, (_, i) => ({ candidate: `c${i}`, competencyId: "k", first: 3, second: 3, ai: null }));
    expect(group(computeAgreement(rows)).icc.status).toBe("undefined");
  });

  it("the 95% interval covers the true ICC (0.44) in at least 88% of simulated studies, and is about 0.16 wide each side at 100 pairs", () => {
    let covered = 0;
    let half = 0;
    const studies = 120;
    for (let s = 0; s < studies; s++) {
      const g = group(computeAgreement(study(1000 + s, 100), { resamples: 300, seed: `cov-${s}` }));
      if (g.icc.status !== "ok") throw new Error("expected a number");
      if (g.icc.low <= 0.44 && 0.44 <= g.icc.high) covered += 1;
      half += (g.icc.high - g.icc.low) / 2;
    }
    expect(covered / studies).toBeGreaterThanOrEqual(0.88);
    expect(half / studies).toBeGreaterThan(fixtures["interval_half_width_icc_at_true_0.44"]["100"] - 0.04);
    expect(half / studies).toBeLessThan(fixtures["interval_half_width_icc_at_true_0.44"]["100"] + 0.04);
  });

  it("pools competencies by resampling whole interviews, and keeps per-competency groups", () => {
    const rows: PairRow[] = [];
    for (const k of ["a", "b"]) for (const r of study(k === "a" ? 11 : 12, 40)) rows.push({ ...r, competencyId: k });
    const out = computeAgreement(rows);
    expect(out.groups.map((g) => g.competencyId).sort()).toEqual(["*", "a", "b"]);
    const pooled = group(out, "*");
    expect(pooled.nPairs).toBe(80);
    expect(pooled.nCandidates).toBe(40);
    expect(pooled.icc.status).toBe("ok");
  });

  it("reports percent identical, percent within one, and the signed AI-minus-first difference with an interval", () => {
    const rows: PairRow[] = Array.from({ length: 60 }, (_, i) => ({ candidate: `c${i}`, competencyId: "k", first: 1 + (i % 5), second: 1 + ((i + (i % 3 === 0 ? 1 : 0)) % 5), ai: Math.min(5, 1 + (i % 5) + 1) }));
    const g = group(computeAgreement(rows));
    expect(g.pctIdentical).toBeGreaterThan(0.5);
    expect(g.pctWithinOne).toBeGreaterThan(g.pctIdentical!);
    if (g.aiMinusFirst.status !== "ok") throw new Error("expected a number");
    expect(g.aiMinusFirst.estimate).toBeGreaterThan(0.7);
    expect(g.aiMinusFirst.low).toBeLessThanOrEqual(g.aiMinusFirst.estimate);
    expect(g.aiMinusFirst.n).toBe(60);
  });

  it("AI-minus-first needs only a first rating and an AI score, not a second rating", () => {
    const rows: PairRow[] = Array.from({ length: 40 }, (_, i) => ({ candidate: `c${i}`, competencyId: "k", first: 3, second: null, ai: 4 }));
    const g = group(computeAgreement(rows));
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
  const normal = normals(seed);
  const means = [2.4, 2.7, 3.0, 3.3, 3.6, 3.9];
  const rows: PairRow[] = [];
  for (let i = 0; i < n; i++) {
    means.forEach((mu, k) => {
      const t = mu + SD_TRUTH * normal();
      rows.push({ candidate: `c${i}`, competencyId: `k${k}`, first: t + SD_NOISE * normal(), second: t + SD_NOISE * normal(), ai: null });
    });
  }
  return rows;
}

describe("the pooled '*' row (Science R7S-2)", () => {
  it("is insufficient_data with 5 interviews, even though 6 competencies make 30 pairs", () => {
    const star = group(computeAgreement(sixCompetencies(5, 3)), "*");
    expect(star.nPairs).toBe(30);
    expect(star.icc.status).toBe("insufficient_data");
    expect(star.qwk.status).toBe("insufficient_data");
    expect(star.pctIdentical).not.toBeNull();
    expect(group(computeAgreement(sixCompetencies(5, 3)), "k0").icc.status).toBe("insufficient_data");
  });

  it("is the mean of the per-competency ICCs, not one ICC over all pairs: competency means that differ do not inflate it", () => {
    const rows = sixCompetencies(60, 21);
    const out = computeAgreement(rows, { resamples: 200 });
    const own = out.groups.filter((g) => g.competencyId !== "*").map((g) => (g.icc.status === "ok" ? g.icc.estimate : NaN));
    expect(own.every(Number.isFinite)).toBe(true);
    const star = group(out, "*");
    if (star.icc.status !== "ok") throw new Error(JSON.stringify(star.icc));
    expect(star.icc.estimate).toBeCloseTo(own.reduce((s, v) => s + v, 0) / own.length, 9);
    expect(star.icc.estimate).toBeLessThanOrEqual(Math.max(...own));
    const naive = iccFromMoments(momentsOf(rows.map((r) => [r.first, r.second!] as [number, number])))!;
    expect(naive).toBeGreaterThan(Math.max(...own));
    expect(star.icc.low).toBeLessThan(star.icc.estimate);
    expect(star.icc.high).toBeGreaterThan(star.icc.estimate);
  });
});

describe("interval gate and coverage at the minimum", () => {
  it("an interval needs 30 interviews, not 30 pairs: AI-minus-first from 6 competencies of 5 interviews is insufficient", () => {
    const rows = sixCompetencies(5, 4).map((r) => ({ ...r, ai: 4 }));
    expect(group(computeAgreement(rows), "*").aiMinusFirst.status).toBe("insufficient_data");
  });

  it("with integer scores the 95% interval at 30 pairs still covers the true ICC (0.44) in at least 85% of 150 studies", () => {
    let covered = 0;
    const studies = 150;
    for (let s = 0; s < studies; s++) {
      const normal = normals(5000 + s);
      const rows: PairRow[] = Array.from({ length: 30 }, (_, i) => {
        const t = 3 + 0.9 * normal();
        const rate = () => Math.min(5, Math.max(1, Math.round(t + 0.95 * normal())));
        return { candidate: `c${i}`, competencyId: "k", first: rate(), second: rate(), ai: null };
      });
      const g = group(computeAgreement(rows, { resamples: 400, seed: `int-${s}` }));
      if (g.icc.status === "ok" && g.icc.low <= 0.44 && 0.44 <= g.icc.high) covered += 1;
    }
    expect(covered / studies).toBeGreaterThanOrEqual(0.85);
  });
});
