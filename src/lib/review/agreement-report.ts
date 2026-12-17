import { eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { agreementSnapshots } from "../db/schema";
import { newId } from "../ids";
import { loadRetentionDays } from "../settings";
import {
  MIN_PAIRS,
  addMoments,
  computeAgreement,
  emptyMoments,
  iccIntervalFromMoments,
  interviewsNeeded,
  momentsOf,
  planPeriods,
  pushTo,
  type AgreementGroup,
  type Moments,
  type Stat,
} from "./agreement";
import { collectPairs, type TimedPair } from "./agreement-pairs";
import { SECOND_RATING_SHARE } from "./second-rating";

type Statistic = "icc_2_1" | "ai_minus_first";
type Snapshot = typeof agreementSnapshots.$inferSelect;
type Interval = { estimate: number; low: number; high: number };
const CARRY = ":carry";

type PooledPeriod = { competencyId: string; statistic: Statistic; start: string; end: string; n: number; stored: boolean };

type AgreementReport = {
  groups: AgreementGroup[];
  periods: PooledPeriod[];
  minPairs: number;
  resamples: number;
  raters: number;
  pairs: number;
  excludedAfterExposure: number;
  excludedBeforeLive: number;
  gated: boolean;
  interviewsNeeded: number;
  retentionDays: number;
  note: string;
};

const monthOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

const months = (start: string, end: string): string[] => {
  const out: string[] = [];
  let [y, m] = start.split("-").map(Number) as [number, number];
  const [ey, em] = end.split("-").map(Number) as [number, number];
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) [y, m] = [y + 1, 1];
  }
  return out;
};

const sumsOf = (r: { nPairs: number; sa: number; sb: number; saa: number; sbb: number; sab: number }): Moments => ({ n: r.nPairs, sa: r.sa, sb: r.sb, saa: r.saa, sbb: r.sbb, sab: r.sab });

/** Mean of (a - b) over the pairs, with a normal-approximation 95% interval from the same sums. */
function meanDiffFromMoments(m: Moments): Interval | null {
  if (m.n < 2) return null;
  const mean = (m.sa - m.sb) / m.n;
  const variance = Math.max(0, (m.saa - 2 * m.sab + m.sbb - m.n * mean * mean) / (m.n - 1));
  const half = (1.96 * Math.sqrt(variance)) / Math.sqrt(m.n);
  return { estimate: mean, low: mean - half, high: mean + half };
}

const intervalOf = (statistic: Statistic, m: Moments): Interval | null => (statistic === "icc_2_1" ? iccIntervalFromMoments(m) : meanDiffFromMoments(m));

/** The two numbers each statistic compares: first and second rating, or AI score and first rating. */
const pairOf = (statistic: Statistic) => (r: TimedPair): [number, number] | null => (statistic === "icc_2_1" ? (r.second === null ? null : [r.first, r.second]) : r.ai === null ? null : [r.ai, r.first]);

/** One series' stored and carried snapshot rows, and every month they cover. */
function storedSeries(snaps: Snapshot[], competencyId: string, statistic: Statistic) {
  const stored = snaps.filter((s) => s.competencyId === competencyId && s.statistic === statistic);
  const carried = snaps.filter((s) => s.competencyId === competencyId && s.statistic === statistic + CARRY);
  const covered = new Set([...stored, ...carried].flatMap((s) => months(s.periodStart, s.periodEnd)));
  return { stored, carried, covered };
}

/** The series' live pairs grouped by month, for months not covered and, when given, before `before`. */
function uncoveredMonths(rows: TimedPair[], competencyId: string, statistic: Statistic, covered: Set<string>, before?: string): Map<string, TimedPair[]> {
  const pair = pairOf(statistic);
  const byMonth = new Map<string, TimedPair[]>();
  for (const r of rows) {
    if ((competencyId !== "*" && r.competencyId !== competencyId) || pair(r) === null) continue;
    const m = monthOf(r.at);
    if ((before === undefined || m < before) && !covered.has(m)) pushTo(byMonth, m, r);
  }
  return byMonth;
}

const pendingPeriods = (statistic: Statistic, carried: Snapshot[], byMonth: Map<string, TimedPair[]>) => [
  ...carried.map((c) => ({ month: c.periodStart, end: c.periodEnd, m: sumsOf(c) })),
  ...[...byMonth].map(([month, list]) => ({ month, m: momentsOf(list.map((r) => pairOf(statistic)(r)!)) })),
];

/** A competency's stored snapshot sums plus live pairs from months no snapshot covers, and the periods that went in. Null when nothing is stored. */
function pooledSeries(competencyId: string, statistic: Statistic, live: TimedPair[], snaps: Snapshot[]): { sums: Moments; periods: PooledPeriod[] } | null {
  const { stored, carried, covered } = storedSeries(snaps, competencyId, statistic);
  if (stored.length === 0 && carried.length === 0) return null;
  const pending = pendingPeriods(statistic, carried, uncoveredMonths(live, competencyId, statistic, covered));
  const plan = planPeriods(pending);
  const shown: PooledPeriod[] = [
    ...stored.map((s) => ({ competencyId, statistic, start: s.periodStart, end: s.periodEnd, n: s.nPairs, stored: true })),
    ...plan.periods.map((p) => ({ competencyId, statistic, start: p.start, end: p.end, n: p.m.n, stored: false })),
  ].sort((a, b) => a.start.localeCompare(b.start));
  const last = shown[shown.length - 1];
  if (plan.carry && last) {
    last.n += plan.carry.m.n;
    last.end = plan.carry.end > last.end ? plan.carry.end : last.end;
    last.stored = false;
  }
  const sums = [...stored.map(sumsOf), ...pending.map((p) => p.m)].reduce(addMoments, emptyMoments());
  return { sums, periods: shown };
}

function pooledStat(statistic: Statistic, sums: Moments): Stat {
  if (sums.n < MIN_PAIRS) return { status: "insufficient_data", n: sums.n, minPairs: MIN_PAIRS };
  const fig = intervalOf(statistic, sums);
  return fig ? { status: "ok", n: sums.n, estimate: fig.estimate, low: fig.low, high: fig.high } : { status: "undefined", n: sums.n };
}

export async function buildAgreementReport(db: Db): Promise<AgreementReport> {
  const { rows, raters, excludedAfterExposure, excludedBeforeLive, gated } = await collectPairs(db);
  const retentionDays = await loadRetentionDays(db);
  const { groups, minPairs, resamples } = computeAgreement(rows);
  const snaps = gated ? [] : await db.select().from(agreementSnapshots);
  const periods: PooledPeriod[] = [];
  let anyPooledIcc = false;
  for (const g of groups) {
    for (const statistic of ["icc_2_1", "ai_minus_first"] as const) {
      const pooled = g.competencyId === "*" && statistic === "icc_2_1" ? null : pooledSeries(g.competencyId, statistic, rows, snaps);
      if (!pooled) continue;
      periods.push(...pooled.periods);
      const stat = pooledStat(statistic, pooled.sums);
      if (statistic === "ai_minus_first") g.aiMinusFirst = stat;
      else {
        g.icc = stat;
        anyPooledIcc = true;
      }
    }
  }
  const star = groups.find((g) => g.competencyId === "*");
  if (star && anyPooledIcc) {
    const okOnes = groups.filter((g) => g.competencyId !== "*" && g.icc.status === "ok").map((g) => (g.icc as Extract<Stat, { status: "ok" }>).estimate);
    star.icc =
      okOnes.length > 0
        ? { status: "estimate_only", n: star.nPairs, estimate: okOnes.reduce((s, v) => s + v, 0) / okOnes.length, note: "mean of the per-competency ICCs; no interval from stored sums" }
        : { status: "insufficient_data", n: star.nCandidates, minPairs: MIN_PAIRS };
  }
  const need = interviewsNeeded(MIN_PAIRS, SECOND_RATING_SHARE);
  const volume = `Each competency needs ${MIN_PAIRS} second-rated interviews before a figure appears. With ${Math.round(SECOND_RATING_SHARE * 100)}% of interviews drawn for a second rating, that is about ${need} interviews rated. Ratings are erased after ${retentionDays} days, so ${need} interviews must be rated inside one ${retentionDays}-day window unless monthly snapshots are stored: those add up across windows.`;
  return {
    groups,
    periods,
    minPairs,
    resamples,
    raters,
    pairs: rows.filter((r) => r.second !== null).length,
    excludedAfterExposure,
    excludedBeforeLive,
    gated,
    interviewsNeeded: need,
    retentionDays,
    note: gated
      ? `No figures yet: the review pages do not yet record when AI numbers are shown, so no rating can be counted as blind. ${volume}`
      : `Covers a rolling window of live ratings plus stored monthly sums. ${volume} The pooled "*" row is the mean of the per-competency figures.`,
  };
}

export const REPORT_CACHE_MS = 5 * 60 * 1000;
let cache: { db: Db; at: number; report: AgreementReport } | null = null;

export async function cachedAgreementReport(db: Db, now = new Date()): Promise<AgreementReport> {
  if (cache && cache.db === db && now.getTime() >= cache.at && now.getTime() - cache.at < REPORT_CACHE_MS) return cache.report;
  const report = await buildAgreementReport(db);
  cache = { db, at: now.getTime(), report };
  return report;
}

export const resetAgreementCache = () => {
  cache = null;
};

/**
 * Stores moment sums per competency for closed months not yet covered, merged forward until a period holds 5 pairs.
 * A remainder under 5 replaces the series' carry row. Returns the number of periods stored, not counting carry rows.
 */
export async function writeSnapshots(db: Db, now = new Date()): Promise<number> {
  const { rows } = await collectPairs(db);
  if (rows.length === 0) return 0;
  const retentionDays = await loadRetentionDays(db);
  const current = monthOf(now);
  const existing = await db.select().from(agreementSnapshots);
  const ids = [...new Set(rows.map((r) => r.competencyId))].sort();
  const series: { competencyId: string; statistic: Statistic }[] = [
    ...ids.map((competencyId) => ({ competencyId, statistic: "icc_2_1" as const })),
    ...["*", ...ids].map((competencyId) => ({ competencyId, statistic: "ai_minus_first" as const })),
  ];
  let written = 0;

  for (const { competencyId, statistic } of series) {
    const { carried, covered } = storedSeries(existing, competencyId, statistic);
    const fresh = uncoveredMonths(rows, competencyId, statistic, covered, current);
    if (fresh.size === 0) continue;
    const plan = planPeriods(pendingPeriods(statistic, carried, fresh));
    const base = (start: string, end: string, m: Moments, name: string) => {
      const inGroup = [...fresh].filter(([month]) => month >= start && month <= end).flatMap(([, list]) => list);
      return { id: newId(), periodStart: start, periodEnd: end, competencyId, statistic: name, nPairs: m.n, raters: new Set(inGroup.flatMap((r) => r.raters)).size, sa: m.sa, sb: m.sb, saa: m.saa, sbb: m.sbb, sab: m.sab, retentionDays, createdAt: now };
    };
    const figure = (m: Moments) => {
      const f = competencyId === "*" || m.n < MIN_PAIRS ? null : intervalOf(statistic, m);
      return f ? { estimate: f.estimate, ciLow: f.low, ciHigh: f.high } : { estimate: null, ciLow: null, ciHigh: null };
    };
    const writes: BatchItem<"sqlite">[] = [
      ...carried.map((c) => db.delete(agreementSnapshots).where(eq(agreementSnapshots.id, c.id))),
      ...plan.periods.map((p) => db.insert(agreementSnapshots).values({ ...base(p.start, p.end, p.m, statistic), ...figure(p.m) }).onConflictDoNothing()),
      ...(plan.carry ? [db.insert(agreementSnapshots).values({ ...base(plan.carry.start, plan.carry.end, plan.carry.m, statistic + CARRY), estimate: null, ciLow: null, ciHigh: null }).onConflictDoNothing()] : []),
    ];
    await db.batch(writes as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
    written += plan.periods.length;
  }
  return written;
}
