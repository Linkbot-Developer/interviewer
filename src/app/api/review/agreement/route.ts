import { recruiterOr401 } from "@/lib/api-guard";
import { csvDownload } from "@/lib/csv";
import { getDb } from "@/lib/db";
import { cachedAgreementReport } from "@/lib/review/agreement-report";
import type { Stat } from "@/lib/review/agreement";

const num = (n: number | null | undefined) => (n === null || n === undefined ? "" : Math.round(n * 1000) / 1000);
const percent = (v: number | null) => (v === null ? "" : Math.round(v * 1000) / 10);
const cells = (s: Stat) =>
  s.status === "ok" ? [s.status, s.n, num(s.estimate), num(s.low), num(s.high)] : s.status === "estimate_only" ? [s.status, s.n, num(s.estimate), "", ""] : [s.status, s.n, "", "", ""];

/** Agreement between raters, and between the hidden AI score and the first rater, as CSV. Administrators only. */
export async function GET() {
  const who = await recruiterOr401({ admin: true, noStore: true });
  if (who instanceof Response) return who;
  const db = await getDb();
  const report = await cachedAgreementReport(db, new Date());
  const header = ["competency", "statistic", "status", "n_pairs", "estimate", "ci_low", "ci_high", "n_interviews", "percent_identical", "percent_within_one"];
  const body = report.groups.flatMap((g) => {
    const row = (statistic: string, stat: Stat, extra: (string | number)[]) => [g.competencyId, statistic, ...cells(stat), ...extra];
    return [
      row("icc_2_1", g.icc, [g.nCandidates, percent(g.pctIdentical), percent(g.pctWithinOne)]),
      row("quadratic_weighted_kappa", g.qwk, [g.nCandidates, "", ""]),
      row("ai_minus_first_rater_mean", g.aiMinusFirst, ["", "", ""]),
    ];
  });
  const rows = [
    ["Agreement report: two raters on the same interviews, and the AI score against the first rater (Assisted jobs only)"],
    ["Statistic: ICC(2,1), absolute agreement, single rater. Per competency, from live ratings the interval is a seeded bootstrap over interviews; once stored monthly sums are pooled in, it is the analytic McGraw-Wong 2A interval."],
    ["The competency \"*\" row is the mean of the per-competency figures, not one figure over all pairs; it has an interval only from live interview-level data."],
    [`Below ${report.minPairs} second-rated interviews no number is given (insufficient_data). Ratings saved after a rater saw AI numbers are left out (${report.excludedAfterExposure} so far); ratings from before the review pages went live are left out (${report.excludedBeforeLive}).`],
    [`Raters: ${report.raters}. Pairs with two ratings: ${report.pairs}.`],
    [report.note],
    [],
    header,
    ...body,
    [],
    ["Periods pooled (stored monthly sums, and months not yet stored; none covers fewer than 5 pairs)"],
    ["competency", "statistic", "period_start", "period_end", "n_pairs", "stored"],
    ...report.periods.map((p) => [p.competencyId, p.statistic, p.start, p.end, p.n, p.stored ? "yes" : "no"]),
  ];
  return csvDownload(rows, "agreement.csv");
}
