import { createHash } from "node:crypto";

/**
 * Agreement between two people rating the same interview, and between the AI's hidden ("shadow")
 * score and the first rater. Pure functions: no database, no clock.
 *
 * Statistic: ICC(A,1), which is Shrout & Fleiss ICC(2,1): two-way random effects, absolute agreement,
 * single rater. Absolute agreement because a second rater who is a point more generous on every
 * answer is a disagreement that matters here. The quadratic weighted kappa is the second figure; for
 * two raters it equals Lin's concordance coefficient, so both come from the same six moment sums.
 * The interval is a percentile bootstrap that resamples whole interviews (candidates), not single
 * pairs, because one interview's competencies are not independent of each other.
 */

/** Fewest pairs for which a number is reported. Below this the report says "insufficient data". */
export const MIN_PAIRS = 30;
export const DEFAULT_RESAMPLES = 2000;
const DEFAULT_SEED = "interviewer-agreement-v1";

export type Moments = { n: number; sa: number; sb: number; saa: number; sbb: number; sab: number };
export const emptyMoments = (): Moments => ({ n: 0, sa: 0, sb: 0, saa: 0, sbb: 0, sab: 0 });
export const addMoments = (x: Moments, y: Moments): Moments => ({ n: x.n + y.n, sa: x.sa + y.sa, sb: x.sb + y.sb, saa: x.saa + y.saa, sbb: x.sbb + y.sbb, sab: x.sab + y.sab });
export const momentsOf = (pairs: readonly (readonly [number, number])[]): Moments =>
  pairs.reduce((m, [a, b]) => ({ n: m.n + 1, sa: m.sa + a, sb: m.sb + b, saa: m.saa + a * a, sbb: m.sbb + b * b, sab: m.sab + a * b }), emptyMoments());

const FLAT = 1e-9;

/** ICC(2,1) for two raters from moment sums. null when there are fewer than 2 pairs or nobody varied. */
export function iccFromMoments(m: Moments): number | null {
  const { n } = m;
  if (n < 2) return null;
  const gm = (m.sa + m.sb) / (2 * n);
  const ssRows = 2 * ((m.saa + m.sbb + 2 * m.sab) / 4 - n * gm * gm);
  const ssCols = n * ((m.sa / n - gm) ** 2 + (m.sb / n - gm) ** 2);
  const sst = m.saa + m.sbb - 2 * n * gm * gm;
  if (sst <= FLAT) return null;
  const msr = ssRows / (n - 1);
  const msc = ssCols;
  const mse = (sst - ssRows - ssCols) / (n - 1);
  const denom = msr + mse + (2 * (msc - mse)) / n;
  return denom > FLAT ? (msr - mse) / denom : null;
}

/** Quadratic weighted kappa for two raters (Lin's concordance coefficient) from moment sums. */
export function qwkFromMoments(m: Moments): number | null {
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

// ---------- bootstrap ----------

/** Seeded generator (mulberry32), so a report can be re-run and gives the same interval. */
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

/** Linear-interpolation percentile, as numpy's default. */
function percentile(sorted: number[], p: number): number {
  const pos = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Resamples clusters (one per interview) with replacement; returns the 95% percentile interval, or null if too many resamples were undefined. */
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

// ---------- the report ----------

export type PairRow = {
  /** Groups the rows of one interview. Used in memory only; never stored. */
  candidate: string;
  competencyId: string;
  first: number;
  second: number | null;
  ai: number | null;
};

export type Stat =
  | { status: "ok"; n: number; estimate: number; low: number; high: number }
  /** A figure without an interval: it comes from stored sums, which cannot be resampled by interview. */
  | { status: "estimate_only"; n: number; estimate: number; note: string }
  | { status: "insufficient_data"; n: number; minPairs: number }
  | { status: "undefined"; n: number };

export type AgreementGroup = {
  /** A competency id, or "*" for all competencies pooled. */
  competencyId: string;
  /** Pairs with both a first and a second rating. */
  nPairs: number;
  nCandidates: number;
  icc: Stat;
  qwk: Stat;
  pctIdentical: number | null;
  pctWithinOne: number | null;
  /** Mean of (AI score minus first rater's score). Positive: the AI scores higher. */
  aiMinusFirst: Stat;
};

export type AgreementOptions = { seed?: string; resamples?: number };

const byCandidate = <T extends { candidate: string }>(rows: T[]): T[][] => {
  const map = new Map<string, T[]>();
  for (const r of rows) (map.get(r.candidate) ?? map.set(r.candidate, []).get(r.candidate)!).push(r);
  return [...map.values()];
};

function interval(n: number, estimate: number | null, ci: { low: number; high: number } | null): Stat {
  if (estimate === null || ci === null) return { status: "undefined", n };
  return { status: "ok", n, estimate, low: ci.low, high: ci.high };
}

function momentsStat(rows: PairRow[], pick: (r: PairRow) => readonly [number, number] | null, point: (m: Moments) => number | null, opts: Required<AgreementOptions>, key: string): Stat {
  const used = rows.flatMap((r) => {
    const p = pick(r);
    return p ? [{ candidate: r.candidate, p }] : [];
  });
  const clusters = byCandidate(used).map((g) => momentsOf(g.map((x) => x.p)));
  // The interval resamples interviews, so the minimum counts interviews (for one competency that is the pair count).
  if (used.length < MIN_PAIRS || clusters.length < MIN_PAIRS) return { status: "insufficient_data", n: clusters.length, minPairs: MIN_PAIRS };
  const estimate = point(clusters.reduce(addMoments, emptyMoments()));
  if (estimate === null) return { status: "undefined", n: used.length };
  const ci = bootstrap(clusters, (picked) => point(picked.reduce(addMoments, emptyMoments())), opts.resamples, `${opts.seed}:${key}`);
  return interval(used.length, estimate, ci);
}

/**
 * The pooled "*" row: the mean of the per-competency figures, not one figure over all pairs. Pooling raw
 * pairs counts differences between competencies' average scores as agreement about candidates (with six
 * competencies of mean 2.4 to 3.6 and each ICC 0.44, the pooled ICC reads 0.53). Averaging within
 * competencies removes that by construction, and needs only what the stored sums hold. The interval
 * resamples interviews, so it needs 30 interviews, and every resample recomputes each competency.
 */
function macroStat(rows: PairRow[], point: (m: Moments) => number | null, opts: Required<AgreementOptions>, key: string): Stat {
  const paired = rows.filter((r) => r.second !== null);
  const clusters = byCandidate(paired).map((g) => {
    const by = new Map<string, Moments>();
    for (const r of g) by.set(r.competencyId, addMoments(by.get(r.competencyId) ?? emptyMoments(), momentsOf([[r.first, r.second!]])));
    return by;
  });
  if (clusters.length < MIN_PAIRS) return { status: "insufficient_data", n: clusters.length, minPairs: MIN_PAIRS };
  const sumOf = (cs: Map<string, Moments>[], id: string) => cs.reduce((m, c) => addMoments(m, c.get(id) ?? emptyMoments()), emptyMoments());
  const ids = [...new Set(paired.map((r) => r.competencyId))].sort().filter((id) => sumOf(clusters, id).n >= MIN_PAIRS && point(sumOf(clusters, id)) !== null);
  if (ids.length === 0) return { status: "insufficient_data", n: clusters.length, minPairs: MIN_PAIRS };
  const meanOf = (cs: Map<string, Moments>[]) => {
    const vals = ids.map((id) => point(sumOf(cs, id)));
    return vals.some((v) => v === null) ? null : (vals as number[]).reduce((s, v) => s + v, 0) / vals.length;
  };
  return interval(paired.length, meanOf(clusters), bootstrap(clusters, meanOf, opts.resamples, `${opts.seed}:${key}:mean`));
}

function meanDiff(rows: PairRow[], opts: Required<AgreementOptions>, key: string): Stat {
  const used = rows.filter((r) => r.ai !== null).map((r) => ({ candidate: r.candidate, d: r.ai! - r.first }));
  const clusters = byCandidate(used).map((g) => ({ n: g.length, sum: g.reduce((s, x) => s + x.d, 0) }));
  if (used.length < MIN_PAIRS || clusters.length < MIN_PAIRS) return { status: "insufficient_data", n: clusters.length, minPairs: MIN_PAIRS };
  const mean = (cs: { n: number; sum: number }[]) => cs.reduce((s, c) => s + c.sum, 0) / cs.reduce((s, c) => s + c.n, 0);
  return interval(used.length, mean(clusters), bootstrap(clusters, (picked) => mean(picked), opts.resamples, `${opts.seed}:${key}:diff`));
}

function group(competencyId: string, rows: PairRow[], opts: Required<AgreementOptions>): AgreementGroup {
  const paired = rows.filter((r) => r.second !== null);
  const pick = (r: PairRow) => (r.second === null ? null : ([r.first, r.second] as const));
  return {
    competencyId,
    nPairs: paired.length,
    nCandidates: new Set(paired.map((r) => r.candidate)).size,
    icc: competencyId === "*" ? macroStat(rows, iccFromMoments, opts, "*:icc") : momentsStat(rows, pick, iccFromMoments, opts, `${competencyId}:icc`),
    qwk: competencyId === "*" ? macroStat(rows, qwkFromMoments, opts, "*:qwk") : momentsStat(rows, pick, qwkFromMoments, opts, `${competencyId}:qwk`),
    // A share from one or two pairs would show whether two named raters agreed, so these wait for the minimum too.
    pctIdentical: paired.length >= MIN_PAIRS ? paired.filter((r) => r.first === r.second).length / paired.length : null,
    pctWithinOne: paired.length >= MIN_PAIRS ? paired.filter((r) => Math.abs(r.first - r.second!) <= 1).length / paired.length : null,
    aiMinusFirst: meanDiff(rows, opts, competencyId),
  };
}

/**
 * Agreement per competency and pooled over all competencies ("*"). Each row is one interview's
 * effective first rating (and second, and the AI's score) for one competency.
 */
export function computeAgreement(rows: PairRow[], options: AgreementOptions = {}): { minPairs: number; resamples: number; groups: AgreementGroup[] } {
  const opts = { seed: options.seed ?? DEFAULT_SEED, resamples: options.resamples ?? DEFAULT_RESAMPLES };
  const ids = [...new Set(rows.map((r) => r.competencyId))].sort();
  const groups = [group("*", rows, opts), ...ids.map((id) => group(id, rows.filter((r) => r.competencyId === id), opts))];
  return { minPairs: MIN_PAIRS, resamples: opts.resamples, groups };
}

// ---------- stored aggregates ----------

export const MIN_STORED_PAIRS = 5;

export type Period = { start: string; end: string; m: Moments };

/**
 * Month-by-month moment sums, merged forward so every period to store holds at least 5 pairs (one
 * pair's sums are the two ratings themselves). Whatever is left at the end, under 5, is returned as
 * `carry` instead of being dropped or folded into a period that is already stored: the caller keeps it
 * (sums only, no candidate id) and passes it in again, as a month of its own, with the next run.
 */
export function planPeriods(periods: { month: string; end?: string; m: Moments }[], minN = MIN_STORED_PAIRS): { periods: Period[]; carry: Period | null } {
  const out: Period[] = [];
  let acc: Period | null = null;
  for (const p of [...periods].filter((x) => x.m.n > 0).sort((x, y) => x.month.localeCompare(y.month))) {
    // `end` is set for a carried item that already spans several months.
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

// ---------- analytic interval (McGraw & Wong 1996, case 2A, ICC(A,1)) ----------

function logGamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const k of c) ser += k / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

/** Regularised incomplete beta I_x(a, b) by the continued fraction of Numerical Recipes. */
function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  const cf = (x: number, a: number, b: number) => {
    const tiny = 1e-30;
    let c = 1;
    let d = 1 - ((a + b) * x) / (a + 1);
    if (Math.abs(d) < tiny) d = tiny;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 300; m++) {
      const m2 = 2 * m;
      let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
      d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
      c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      h *= d * c;
      aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
      d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
      c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 1e-14) break;
    }
    return h;
  };
  return x < (a + 1) / (a + b + 2) ? (front * cf(x, a, b)) / a : 1 - (front * cf(1 - x, b, a)) / b;
}

const fCdf = (f: number, d1: number, d2: number) => incompleteBeta((d1 * f) / (d1 * f + d2), d1 / 2, d2 / 2);

/** Upper-tail quantile of the F distribution, by bisection (the CDF is monotone). */
function fQuantile(p: number, d1: number, d2: number): number {
  let lo = 0;
  let hi = 1;
  while (fCdf(hi, d1, d2) < p && hi < 1e12) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (fCdf(mid, d1, d2) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * ICC(A,1) and its 95% interval from the ANOVA mean squares (n targets, k raters). The same formula as
 * moment_ci.py in the d7 science artifacts, which found 94.7 to 95.4% coverage at 30 to 200 pairs.
 * Valid where pairs are interviews, that is, per competency; not for a pooled row.
 */
export function iccInterval(ms: { n: number; k: number; msr: number; msc: number; mse: number }, alpha = 0.05): { estimate: number; low: number; high: number } | null {
  const { n, k, msr, msc, mse } = ms;
  if (n < 3 || !(mse > 0)) return null;
  const r = (msr - mse) / (msr + (k - 1) * mse + (k * (msc - mse)) / n);
  if (!Number.isFinite(r) || r >= 1) return null;
  const a = (k * r) / (n * (1 - r));
  const b = 1 + (k * r * (n - 1)) / (n * (1 - r));
  const v = (a * msc + b * mse) ** 2 / ((a * msc) ** 2 / (k - 1) + (b * mse) ** 2 / ((n - 1) * (k - 1)));
  if (!Number.isFinite(v) || v <= 0) return null;
  const fl = fQuantile(1 - alpha / 2, n - 1, v);
  const fu = fQuantile(1 - alpha / 2, v, n - 1);
  const low = (n * (msr - fl * mse)) / (fl * (k * msc + (k * n - k - n) * mse) + n * msr);
  const high = (n * (fu * msr - mse)) / (k * msc + (k * n - k - n) * mse + n * fu * msr);
  return { estimate: r, low, high };
}

/** ICC(2,1) with the analytic interval from the moment sums of k = 2 raters. null when it cannot be computed. */
export function iccIntervalFromMoments(m: Moments): { estimate: number; low: number; high: number } | null {
  const { n } = m;
  if (n < 3) return null;
  const gm = (m.sa + m.sb) / (2 * n);
  const ssRows = 2 * ((m.saa + m.sbb + 2 * m.sab) / 4 - n * gm * gm);
  const ssCols = n * ((m.sa / n - gm) ** 2 + (m.sb / n - gm) ** 2);
  const sst = m.saa + m.sbb - 2 * n * gm * gm;
  return iccInterval({ n, k: 2, msr: ssRows / (n - 1), msc: ssCols, mse: (sst - ssRows - ssCols) / (n - 1) });
}
