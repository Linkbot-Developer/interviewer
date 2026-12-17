/** Agreement between two raters of the same interview, and between the AI's shadow score and the first rater. Pure functions. */
import { createHash } from "node:crypto";
import { iccInterval } from "./icc-interval";

export const MIN_PAIRS = 30;
const DEFAULT_RESAMPLES = 2000;
const DEFAULT_SEED = "interviewer-agreement-v1";
const MIN_STORED_PAIRS = 5;
const FLAT = 1e-9;

export type Moments = { n: number; sa: number; sb: number; saa: number; sbb: number; sab: number };
export const emptyMoments = (): Moments => ({ n: 0, sa: 0, sb: 0, saa: 0, sbb: 0, sab: 0 });
export const addMoments = (x: Moments, y: Moments): Moments => ({ n: x.n + y.n, sa: x.sa + y.sa, sb: x.sb + y.sb, saa: x.saa + y.saa, sbb: x.sbb + y.sbb, sab: x.sab + y.sab });
export const momentsOf = (pairs: readonly (readonly [number, number])[]): Moments =>
  pairs.reduce((m, [a, b]) => ({ n: m.n + 1, sa: m.sa + a, sb: m.sb + b, saa: m.saa + a * a, sbb: m.sbb + b * b, sab: m.sab + a * b }), emptyMoments());

export function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function twoRaterMeanSquares(m: Moments): { sst: number; msr: number; msc: number; mse: number } {
  const { n } = m;
  const gm = (m.sa + m.sb) / (2 * n);
  const ssRows = 2 * ((m.saa + m.sbb + 2 * m.sab) / 4 - n * gm * gm);
  const ssCols = n * ((m.sa / n - gm) ** 2 + (m.sb / n - gm) ** 2);
  const sst = m.saa + m.sbb - 2 * n * gm * gm;
  return { sst, msr: ssRows / (n - 1), msc: ssCols, mse: (sst - ssRows - ssCols) / (n - 1) };
}

/** ICC(2,1) for two raters from moment sums. null when there are fewer than 2 pairs or nobody varied. */
export function iccFromMoments(m: Moments): number | null {
  const { n } = m;
  if (n < 2) return null;
  const { sst, msr, msc, mse } = twoRaterMeanSquares(m);
  if (sst <= FLAT) return null;
  const denom = msr + mse + (2 * (msc - mse)) / n;
  return denom > FLAT ? (msr - mse) / denom : null;
}

/** ICC(2,1) with the analytic interval from the moment sums of two raters. null when it cannot be computed. */
export function iccIntervalFromMoments(m: Moments): { estimate: number; low: number; high: number } | null {
  const { n } = m;
  if (n < 3) return null;
  const { msr, msc, mse } = twoRaterMeanSquares(m);
  return iccInterval({ n, k: 2, msr, msc, mse });
}

/** Quadratic weighted kappa for two raters (Lin's concordance coefficient) from moment sums. */
function qwkFromMoments(m: Moments): number | null {
  const { n } = m;
  if (n < 2) return null;
  const meanA = m.sa / n;
  const meanB = m.sb / n;
  const varA = m.saa / n - meanA * meanA;
  const varB = m.sbb / n - meanB * meanB;
  const expected = varA + varB + (meanA - meanB) ** 2;
  if (expected <= FLAT) return null;
  const observed = (m.saa + m.sbb - 2 * m.sab) / n;
  return 1 - observed / expected;
}

export const quadraticWeightedKappa = (a: readonly number[], b: readonly number[]) => qwkFromMoments(momentsOf(a.map((x, i) => [x, b[i]!] as const)));

/** ICC(2,1) for any number of raters; rows are targets, columns are raters. null when nobody varied. */
export function iccMatrix(data: readonly (readonly number[])[]): number | null {
  const n = data.length;
  const k = data[0]?.length ?? 0;
  if (n < 2 || k < 2) return null;
  const all = data.flat();
  const gm = all.reduce((s, x) => s + x, 0) / all.length;
  const rowMeans = data.map((r) => r.reduce((s, x) => s + x, 0) / k);
  const colMeans = Array.from({ length: k }, (_, j) => data.reduce((s, r) => s + r[j]!, 0) / n);
  const sst = all.reduce((s, x) => s + (x - gm) ** 2, 0);
  if (sst <= FLAT) return null;
  const ssRows = k * rowMeans.reduce((s, x) => s + (x - gm) ** 2, 0);
  const ssCols = n * colMeans.reduce((s, x) => s + (x - gm) ** 2, 0);
  const msr = ssRows / (n - 1);
  const msc = ssCols / (k - 1);
  const mse = (sst - ssRows - ssCols) / ((n - 1) * (k - 1));
  const denom = msr + (k - 1) * mse + (k * (msc - mse)) / n;
  return denom > FLAT ? (msr - mse) / denom : null;
}

/** Seeded mulberry32 generator. */
function seeded(seed: string): () => number {
  let s = createHash("sha256").update(seed).digest().readUInt32BE(0);
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Linear-interpolation percentile of a sorted list. */
function percentile(sorted: number[], p: number): number {
  const pos = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Resamples clusters with replacement; returns the 95% percentile interval, or null if too many resamples were undefined. */
function bootstrap<C>(clusters: C[], stat: (picked: C[]) => number | null, resamples: number, seed: string): { low: number; high: number } | null {
  const rand = seeded(seed);
  const values: number[] = [];
  const picked: C[] = new Array(clusters.length);
  for (let b = 0; b < resamples; b++) {
    for (let i = 0; i < clusters.length; i++) picked[i] = clusters[Math.floor(rand() * clusters.length)]!;
    const v = stat(picked);
    if (v !== null && Number.isFinite(v)) values.push(v);
  }
  if (values.length < resamples / 2) return null;
  values.sort((x, y) => x - y);
  return { low: percentile(values, 2.5), high: percentile(values, 97.5) };
}

export type PairRow = {
  candidate: string;
  competencyId: string;
  first: number;
  second: number | null;
  ai: number | null;
};

export type Stat =
  | { status: "ok"; n: number; estimate: number; low: number; high: number }
  | { status: "estimate_only"; n: number; estimate: number; note: string }
  | { status: "insufficient_data"; n: number; minPairs: number }
  | { status: "undefined"; n: number };

export type AgreementGroup = {
  /** A competency id, or "*" for all competencies pooled. */
  competencyId: string;
  nPairs: number;
  nCandidates: number;
  icc: Stat;
  qwk: Stat;
  pctIdentical: number | null;
  pctWithinOne: number | null;
  aiMinusFirst: Stat;
};

type AgreementOptions = { seed: string; resamples: number };

const insufficient = (n: number): Stat => ({ status: "insufficient_data", n, minPairs: MIN_PAIRS });

const byCandidate = <T extends { candidate: string }>(rows: T[]): T[][] => {
  const map = new Map<string, T[]>();
  for (const r of rows) pushTo(map, r.candidate, r);
  return [...map.values()];
};

function interval(n: number, estimate: number | null, ci: { low: number; high: number } | null): Stat {
  if (estimate === null || ci === null) return { status: "undefined", n };
  return { status: "ok", n, estimate, low: ci.low, high: ci.high };
}

const pairedScores = (r: PairRow) => (r.second === null ? null : ([r.first, r.second] as const));

/** One competency's figure from first and second ratings, with an interval that resamples interviews. */
function momentsStat(rows: PairRow[], point: (m: Moments) => number | null, opts: AgreementOptions, key: string): Stat {
  const used = rows.flatMap((r) => {
    const p = pairedScores(r);
    return p ? [{ candidate: r.candidate, p }] : [];
  });
  const clusters = byCandidate(used).map((g) => momentsOf(g.map((x) => x.p)));
  if (used.length < MIN_PAIRS || clusters.length < MIN_PAIRS) return insufficient(clusters.length);
  const estimate = point(clusters.reduce(addMoments, emptyMoments()));
  if (estimate === null) return { status: "undefined", n: used.length };
  const ci = bootstrap(clusters, (picked) => point(picked.reduce(addMoments, emptyMoments())), opts.resamples, `${opts.seed}:${key}`);
  return interval(used.length, estimate, ci);
}

/** The pooled "*" figure: the mean of the per-competency figures, with an interval that resamples interviews. */
function macroStat(rows: PairRow[], point: (m: Moments) => number | null, opts: AgreementOptions, key: string): Stat {
  const paired = rows.filter((r) => r.second !== null);
  const clusters = byCandidate(paired).map((g) => {
    const by = new Map<string, Moments>();
    for (const r of g) by.set(r.competencyId, addMoments(by.get(r.competencyId) ?? emptyMoments(), momentsOf([[r.first, r.second!]])));
    return by;
  });
  if (clusters.length < MIN_PAIRS) return insufficient(clusters.length);
  const sumOf = (cs: Map<string, Moments>[], id: string) => cs.reduce((m, c) => addMoments(m, c.get(id) ?? emptyMoments()), emptyMoments());
  const ids = [...new Set(paired.map((r) => r.competencyId))].sort().filter((id) => {
    const sums = sumOf(clusters, id);
    return sums.n >= MIN_PAIRS && point(sums) !== null;
  });
  if (ids.length === 0) return insufficient(clusters.length);
  const meanOf = (cs: Map<string, Moments>[]) => {
    const vals = ids.map((id) => point(sumOf(cs, id)));
    return vals.some((v) => v === null) ? null : (vals as number[]).reduce((s, v) => s + v, 0) / vals.length;
  };
  return interval(paired.length, meanOf(clusters), bootstrap(clusters, meanOf, opts.resamples, `${opts.seed}:${key}:mean`));
}

function meanDiff(rows: PairRow[], opts: AgreementOptions, key: string): Stat {
  const used = rows.filter((r) => r.ai !== null).map((r) => ({ candidate: r.candidate, d: r.ai! - r.first }));
  const clusters = byCandidate(used).map((g) => ({ n: g.length, sum: g.reduce((s, x) => s + x.d, 0) }));
  if (used.length < MIN_PAIRS || clusters.length < MIN_PAIRS) return insufficient(clusters.length);
  const mean = (cs: { n: number; sum: number }[]) => cs.reduce((s, c) => s + c.sum, 0) / cs.reduce((s, c) => s + c.n, 0);
  return interval(used.length, mean(clusters), bootstrap(clusters, mean, opts.resamples, `${opts.seed}:${key}:diff`));
}

function group(competencyId: string, rows: PairRow[], opts: AgreementOptions): AgreementGroup {
  const paired = rows.filter((r) => r.second !== null);
  const pooled = competencyId === "*";
  return {
    competencyId,
    nPairs: paired.length,
    nCandidates: new Set(paired.map((r) => r.candidate)).size,
    icc: pooled ? macroStat(rows, iccFromMoments, opts, "*:icc") : momentsStat(rows, iccFromMoments, opts, `${competencyId}:icc`),
    qwk: pooled ? macroStat(rows, qwkFromMoments, opts, "*:qwk") : momentsStat(rows, qwkFromMoments, opts, `${competencyId}:qwk`),
    pctIdentical: paired.length >= MIN_PAIRS ? paired.filter((r) => r.first === r.second).length / paired.length : null,
    pctWithinOne: paired.length >= MIN_PAIRS ? paired.filter((r) => Math.abs(r.first - r.second!) <= 1).length / paired.length : null,
    aiMinusFirst: meanDiff(rows, opts, competencyId),
  };
}

/** Agreement per competency and pooled over all competencies ("*"). Each row is one interview's ratings for one competency. */
export function computeAgreement(rows: PairRow[], options: Partial<AgreementOptions> = {}): { minPairs: number; resamples: number; groups: AgreementGroup[] } {
  const opts = { seed: options.seed ?? DEFAULT_SEED, resamples: options.resamples ?? DEFAULT_RESAMPLES };
  const ids = [...new Set(rows.map((r) => r.competencyId))].sort();
  const groups = [group("*", rows, opts), ...ids.map((id) => group(id, rows.filter((r) => r.competencyId === id), opts))];
  return { minPairs: MIN_PAIRS, resamples: opts.resamples, groups };
}

type Period = { start: string; end: string; m: Moments };

/**
 * Merges month-by-month moment sums forward so every returned period holds at least `minN` pairs.
 * The remainder under `minN` comes back as `carry` for the caller to pass in again with the next run.
 */
export function planPeriods(periods: { month: string; end?: string; m: Moments }[], minN = MIN_STORED_PAIRS): { periods: Period[]; carry: Period | null } {
  const out: Period[] = [];
  let acc: Period | null = null;
  for (const p of periods.filter((x) => x.m.n > 0).sort((x, y) => x.month.localeCompare(y.month))) {
    acc = acc ? { start: acc.start, end: p.end ?? p.month, m: addMoments(acc.m, p.m) } : { start: p.month, end: p.end ?? p.month, m: p.m };
    if (acc.m.n >= minN) {
      out.push(acc);
      acc = null;
    }
  }
  return { periods: out, carry: acc };
}

/** Interviews that must be rated to get `minPairs` second-rated ones when `share` of them are drawn. */
export const interviewsNeeded = (minPairs: number, share: number): number => Math.ceil(Math.round((minPairs / share) * 1e6) / 1e6);
