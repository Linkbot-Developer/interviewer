import { asc, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { agreementSnapshots, applications, candidates, jobs, ratings, reports, settings } from "../db/schema";
import { hasStages } from "../stages/guide";
import { newId } from "../ids";
import {
  MIN_PAIRS,
  addMoments,
  computeAgreement,
  emptyMoments,
  iccIntervalFromMoments,
  interviewsNeeded,
  momentsOf,
  planPeriods,
  type AgreementGroup,
  type Moments,
  type PairRow,
  type Stat,
} from "./agreement";
import { SECOND_RATING_SHARE } from "./second-rating";
import { aiVisible, reviewPagesLiveAt } from "./visibility";

/** A pair row plus what the stored snapshots need: when it happened and who rated, in memory only. */
export type TimedPair = PairRow & { at: Date; raters: string[] };

const person = (r: { raterUserId: string | null; raterEmail: string }) => r.raterUserId ?? `email:${r.raterEmail}`;
const monthOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

/**
 * One row per interview and competency from the ledger. For each role the rater is the one whose
 * earliest rating from before they saw AI numbers came first; their latest such rating counts.
 * Ratings saved after a rater saw AI numbers stay in the ledger but are never used (and are counted).
 *
 * Nothing counts until the review pages record when AI numbers are shown (REVIEW_PAGES_LIVE_AT): while
 * that is unset this returns no pairs and `gated: true`; once set, ratings created before it are left
 * out and counted. The AI score is kept only for interviews of an Assisted job: in a Rate first job the
 * AI's score is hidden from everyone, and a figure built from it would let two downloads one interview
 * apart reveal one candidate's hidden score.
 */
export async function collectPairs(
  db: Db,
  opts: { liveAt?: Date | null } = {},
): Promise<{ rows: TimedPair[]; raters: number; excludedAfterExposure: number; excludedBeforeLive: number; gated: boolean }> {
  const every = await db.select().from(ratings).orderBy(asc(ratings.createdAt), asc(ratings.id));
  const liveAt = "liveAt" in opts ? (opts.liveAt ?? null) : reviewPagesLiveAt();
  if (liveAt === null) return { rows: [], raters: 0, excludedAfterExposure: 0, excludedBeforeLive: every.length, gated: true };
  const all = every.filter((r) => r.createdAt.getTime() >= liveAt.getTime());
  const excludedBeforeLive = every.length - all.length;
  const modeOf = new Map((await db.select({ id: jobs.id, reviewMode: jobs.reviewMode }).from(jobs)).map((j) => [j.id, j.reviewMode]));
  const sessions = await db.select({ id: candidates.id, jobId: candidates.jobId, applicationId: candidates.applicationId, stageIndex: candidates.stageIndex }).from(candidates);
  const jobOf = new Map(sessions.map((c) => [c.id, c.jobId]));
  // Method (round 2): the unit of resampling and of "candidates" is the person, not the session. A person interviewed in
  // three stages is three sessions that share an application, so their rows form ONE cluster keyed by the application id
  // (a session with no application is its own cluster, as before). Stages split a guide's rounds between them, so a competency
  // normally appears in one stage only; if a custom plan repeats it, the pair from the earliest stage's session counts and the
  // later ones are left out, so one person never contributes two pairs to one competency.
  // Only an application with stages groups its sessions: any other session stays its own cluster, exactly as before.
  const staged = new Set((await db.select({ id: applications.id, mode: applications.mode, stages: applications.stages }).from(applications)).filter((a) => hasStages(a)).map((a) => a.id));
  const clusterOf = new Map(sessions.map((c) => [c.id, c.applicationId && staged.has(c.applicationId) ? c.applicationId : c.id]));
  const stageOf = new Map(sessions.map((c) => [c.id, c.stageIndex]));
  const aiByCandidate = new Map<string, Map<string, number | null>>();
  for (const r of await db.select().from(reports)) {
    const mode = modeOf.get(jobOf.get(r.candidateId) ?? "");
    if (mode !== undefined && aiVisible({ reviewMode: mode })) aiByCandidate.set(r.candidateId, new Map(r.report.competencies.map((c) => [c.competencyId, c.score])));
  }
  const excludedAfterExposure = all.filter((r) => r.sawAiAt !== null).length;

  const byCandidate = new Map<string, typeof all>();
  for (const r of all) if (r.sawAiAt === null) (byCandidate.get(r.candidateId) ?? byCandidate.set(r.candidateId, []).get(r.candidateId)!).push(r);

  const rows: TimedPair[] = [];
  const seen = new Set<string>();
  const taken = new Set<string>(); // cluster|competency pairs already counted
  const ordered = [...byCandidate].sort(([a], [b]) => (stageOf.get(a) ?? 0) - (stageOf.get(b) ?? 0));
  for (const [candidateId, list] of ordered) {
    const pick = (role: "first" | "second") => list.filter((r) => r.role === role)[0] && person(list.filter((r) => r.role === role)[0]!); // earliest rater (list is oldest first)
    const firstRater = pick("first");
    const secondRater = pick("second");
    if (!firstRater) continue;
    const latest = (role: "first" | "second", who: string | undefined) => {
      const m = new Map<string, (typeof all)[number]>();
      if (who) for (const r of list) if (r.role === role && person(r) === who) m.set(r.competencyId, r);
      return m;
    };
    const first = latest("first", firstRater);
    const second = latest("second", secondRater);
    for (const [competencyId, f] of first) {
      if (f.score === null) continue;
      const cluster = clusterOf.get(candidateId) ?? candidateId;
      if (taken.has(`${cluster}|${competencyId}`)) continue;
      taken.add(`${cluster}|${competencyId}`);
      const s = second.get(competencyId);
      const ai = aiByCandidate.get(candidateId)?.get(competencyId) ?? null;
      const times = [f.createdAt, ...(s?.score != null ? [s.createdAt] : [])];
      rows.push({
        candidate: cluster,
        competencyId,
        first: f.score,
        second: s?.score ?? null,
        ai,
        at: new Date(Math.max(...times.map((t) => t.getTime()))),
        raters: [firstRater, ...(s?.score != null && secondRater ? [secondRater] : [])],
      });
      seen.add(firstRater);
      if (s?.score != null && secondRater) seen.add(secondRater);
    }
  }
  return { rows, raters: seen.size, excludedAfterExposure, excludedBeforeLive, gated: false };
}

type Statistic = "icc_2_1" | "ai_minus_first";
const CARRY = ":carry";

/** One period that went into a pooled figure. `stored` is true only for a row that exists as such. */
export type PooledPeriod = { competencyId: string; statistic: Statistic; start: string; end: string; n: number; stored: boolean };

export type AgreementReport = {
  groups: AgreementGroup[];
  /** Periods behind each pooled figure: stored monthly sums, and months not yet stored. Never a period under 5 pairs. */
  periods: PooledPeriod[];
  minPairs: number;
  resamples: number;
  raters: number;
  pairs: number;
  excludedAfterExposure: number;
  excludedBeforeLive: number;
  /** True while the review pages do not yet record AI exposure: no figure is built. */
  gated: boolean;
  interviewsNeeded: number;
  retentionDays: number;
  note: string;
};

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

/** Mean of (a - b) over the pairs, with a normal-approximation 95% interval from the same sums (n >= 30 here). */
function meanDiffFromMoments(m: Moments): { estimate: number; low: number; high: number } | null {
  if (m.n < 2) return null;
  const mean = (m.sa - m.sb) / m.n;
  const variance = Math.max(0, (m.saa - 2 * m.sab + m.sbb - m.n * mean * mean) / (m.n - 1));
  const half = (1.96 * Math.sqrt(variance)) / Math.sqrt(m.n);
  return { estimate: mean, low: mean - half, high: mean + half };
}

/** The rows of one series: the pair of numbers each statistic compares. a = first, b = second; or a = AI, b = first. */
const pairOf = (statistic: Statistic) => (r: TimedPair): [number, number] | null => (statistic === "icc_2_1" ? (r.second === null ? null : [r.first, r.second]) : r.ai === null ? null : [r.ai, r.first]);

/**
 * The pooled readout per competency (Science R7S-1): the stored snapshot sums, plus the sums of live pairs
 * in months no stored period covers, combined and read as one ICC with the McGraw-Wong 2A interval (valid
 * where a pair is an interview, i.e. per competency). Returns the periods that went in.
 */
function pooledSeries(
  competencyId: string,
  statistic: Statistic,
  live: TimedPair[],
  snaps: (typeof agreementSnapshots.$inferSelect)[],
): { sums: Moments; periods: PooledPeriod[] } | null {
  const stored = snaps.filter((s) => s.competencyId === competencyId && s.statistic === statistic);
  const carried = snaps.filter((s) => s.competencyId === competencyId && s.statistic === statistic + CARRY);
  if (stored.length === 0 && carried.length === 0) return null; // nothing stored: the live figure (with its bootstrap interval) stands
  const covered = new Set([...stored, ...carried].flatMap((s) => months(s.periodStart, s.periodEnd)));
  const perMonth = new Map<string, TimedPair[]>();
  for (const r of live.filter((x) => (competencyId === "*" || x.competencyId === competencyId) && pairOf(statistic)(x) !== null)) {
    const m = monthOf(r.at);
    if (!covered.has(m)) (perMonth.get(m) ?? perMonth.set(m, []).get(m)!).push(r);
  }
  const pending = [
    ...carried.map((c) => ({ month: c.periodStart, end: c.periodEnd, m: sumsOf(c) })),
    ...[...perMonth].map(([month, list]) => ({ month, m: momentsOf(list.map((r) => pairOf(statistic)(r)!)) })),
  ];
  const plan = planPeriods(pending);
  const shown: PooledPeriod[] = [
    ...stored.map((s) => ({ competencyId, statistic, start: s.periodStart, end: s.periodEnd, n: s.nPairs, stored: true })),
    ...plan.periods.map((p) => ({ competencyId, statistic, start: p.start, end: p.end, n: p.m.n, stored: false })),
  ].sort((a, b) => a.start.localeCompare(b.start));
  if (plan.carry) {
    // The tail under 5 is in the sums, but no period is listed under 5: it joins the last one shown.
    const last = shown[shown.length - 1];
    if (last) {
      last.n += plan.carry.m.n;
      last.end = plan.carry.end > last.end ? plan.carry.end : last.end;
      last.stored = false;
    }
  }
  const sums = [...stored.map(sumsOf), ...pending.map((p) => p.m)].reduce(addMoments, emptyMoments());
  return { sums, periods: shown };
}

export async function buildAgreementReport(db: Db, _now = new Date()): Promise<AgreementReport> {
  const { rows, raters, excludedAfterExposure, excludedBeforeLive, gated } = await collectPairs(db);
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const retentionDays = cfg?.retentionDays ?? 30;
  const out = computeAgreement(rows);
  const snaps = gated ? [] : await db.select().from(agreementSnapshots);
  const periods: PooledPeriod[] = [];
  const groups = out.groups.map((g) => ({ ...g }));
  const iccOf = new Map<string, Stat>();
  for (const g of groups) {
    for (const statistic of ["icc_2_1", "ai_minus_first"] as const) {
      const pooled = g.competencyId === "*" && statistic === "icc_2_1" ? null : pooledSeries(g.competencyId, statistic, rows, snaps);
      if (!pooled) continue;
      periods.push(...pooled.periods);
      const { sums } = pooled;
      let stat: Stat;
      if (sums.n < MIN_PAIRS) stat = { status: "insufficient_data", n: sums.n, minPairs: MIN_PAIRS };
      else {
        const fig = statistic === "icc_2_1" ? iccIntervalFromMoments(sums) : meanDiffFromMoments(sums);
        stat = fig ? { status: "ok", n: sums.n, estimate: fig.estimate, low: fig.low, high: fig.high } : { status: "undefined", n: sums.n };
      }
      if (statistic === "icc_2_1") {
        g.icc = stat;
        iccOf.set(g.competencyId, stat);
      } else g.aiMinusFirst = stat;
    }
  }
  // The pooled "*" ICC is the mean of the per-competency ICCs. When any of those came from stored sums there is
  // no interview-level data to resample, so it carries the estimate without an interval.
  const star = groups.find((g) => g.competencyId === "*");
  if (star && iccOf.size > 0) {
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
    minPairs: out.minPairs,
    resamples: out.resamples,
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

/** Five minutes per process: the report loads every rating and runs a bootstrap per group. */
export const REPORT_CACHE_MS = 5 * 60 * 1000;
let cache: { db: Db; at: number; report: AgreementReport } | null = null;

export async function cachedAgreementReport(db: Db, now = new Date()): Promise<AgreementReport> {
  if (cache && cache.db === db && now.getTime() >= cache.at && now.getTime() - cache.at < REPORT_CACHE_MS) return cache.report;
  const report = await buildAgreementReport(db, now);
  cache = { db, at: now.getTime(), report };
  return report;
}

export const resetAgreementCache = () => {
  cache = null;
};

type Series = { competencyId: string; statistic: "icc_2_1" | "ai_minus_first" };

/**
 * Stores aggregate agreement figures: one row per closed period, per competency, with moment sums and no
 * candidate id or text. Writes nothing while the review pages are not live (see collectPairs).
 *
 * Months are merged forward until a period holds at least 5 pairs. A closed month, or run of months,
 * that is still under 5 is not dropped: its sums go into a carry row (statistic "<name>:carry", never
 * exported or listed), which the next run takes back in as a month of its own and deletes when the
 * total reaches 5. Months a stored or carried period already covers are skipped, so stored rows never
 * change and survive the erasure of the ratings they came from. Only the pooled "*" row of the AI-minus-
 * first figure is stored for "*": a pooled ICC is read as the mean of per-competency ICCs, so its sums are not kept.
 * `raters` counts the raters seen among the live pairs of that run (0 when the period is carried sums only).
 * Returns the number of periods stored (not carry rows).
 */
export async function writeSnapshots(db: Db, now = new Date()): Promise<number> {
  const { rows } = await collectPairs(db);
  if (rows.length === 0) return 0;
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const retentionDays = cfg?.retentionDays ?? 30;
  const current = monthOf(now);
  const existing = await db.select().from(agreementSnapshots);
  const ids = [...new Set(rows.map((r) => r.competencyId))].sort();
  const series: Series[] = [
    ...ids.map((competencyId) => ({ competencyId, statistic: "icc_2_1" as const })),
    ...["*", ...ids].map((competencyId) => ({ competencyId, statistic: "ai_minus_first" as const })),
  ];
  let written = 0;

  for (const { competencyId, statistic } of series) {
    const mine = rows.filter((r) => (competencyId === "*" || r.competencyId === competencyId) && pairOf(statistic)(r) !== null);
    const have = existing.filter((e) => e.competencyId === competencyId && (e.statistic === statistic || e.statistic === statistic + CARRY));
    const carries = have.filter((e) => e.statistic === statistic + CARRY);
    const covered = new Set(have.flatMap((e) => months(e.periodStart, e.periodEnd)));
    const fresh = new Map<string, TimedPair[]>();
    for (const r of mine) {
      const m = monthOf(r.at);
      if (m < current && !covered.has(m)) (fresh.get(m) ?? fresh.set(m, []).get(m)!).push(r);
    }
    if (fresh.size === 0) continue; // nothing new: leave stored and carried rows exactly as they are
    const plan = planPeriods([
      ...carries.map((c) => ({ month: c.periodStart, end: c.periodEnd, m: sumsOf(c) })),
      ...[...fresh].map(([month, list]) => ({ month, m: momentsOf(list.map((r) => pairOf(statistic)(r)!)) })),
    ]);
    const base = (start: string, end: string, m: Moments, name: string) => {
      const inGroup = [...fresh].filter(([month]) => month >= start && month <= end).flatMap(([, list]) => list);
      return { id: newId(), periodStart: start, periodEnd: end, competencyId, statistic: name, nPairs: m.n, raters: new Set(inGroup.flatMap((r) => r.raters)).size, sa: m.sa, sb: m.sb, saa: m.saa, sbb: m.sbb, sab: m.sab, retentionDays, createdAt: now };
    };
    const figure = (m: Moments) => {
      if (competencyId === "*" || m.n < MIN_PAIRS) return { estimate: null, ciLow: null, ciHigh: null };
      const f = statistic === "icc_2_1" ? iccIntervalFromMoments(m) : meanDiffFromMoments(m);
      return f ? { estimate: f.estimate, ciLow: f.low, ciHigh: f.high } : { estimate: null, ciLow: null, ciHigh: null };
    };
    const writes: BatchItem<"sqlite">[] = [
      ...carries.map((c) => db.delete(agreementSnapshots).where(eq(agreementSnapshots.id, c.id))),
      ...plan.periods.map((p) => db.insert(agreementSnapshots).values({ ...base(p.start, p.end, p.m, statistic), ...figure(p.m) }).onConflictDoNothing()),
      ...(plan.carry ? [db.insert(agreementSnapshots).values({ ...base(plan.carry.start, plan.carry.end, plan.carry.m, statistic + CARRY), estimate: null, ciLow: null, ciHigh: null }).onConflictDoNothing()] : []),
    ];
    if (writes.length > 0) await db.batch(writes as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
    written += plan.periods.length;
  }
  return written;
}

