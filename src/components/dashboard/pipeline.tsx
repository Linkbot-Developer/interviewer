import Link from "next/link";
import { cx } from "@/components/ui/cx";
import { Disclosure } from "@/components/ui/sheet";
import { completionRate, DEFAULT_PERIOD, PERIODS, type Decision, type PeriodDays, type Pipeline } from "@/lib/dashboard/stats";
import { axisDay, axisTop, countDelta, durationDelta, durationText, fullDay, percent, rateDelta } from "./words";

// The period half of the dashboard: the period switch, the headline figures, the daily chart and the funnel. Server
// components; the chart's hover readout is CSS, and every value it shows is also in the chart's table.

/** The period switch: links, so the page stays a server page and the address can be shared. Looks like Segmented. */
export function PeriodLinks({ current }: { current: PeriodDays }) {
  return (
    <nav aria-label="Period" className="ui-seg-group">
      {PERIODS.map((d) => (
        <Link
          key={d}
          href={d === DEFAULT_PERIOD ? "/dashboard" : `/dashboard?period=${d}`}
          scroll={false}
          aria-current={d === current ? "page" : undefined}
          className={cx(
            "text-body grid min-h-10 min-w-11 place-items-center rounded-lg px-3 tabular-nums transition-colors duration-200",
            d === current ? "bg-surface font-semibold text-ink shadow-[inset_0_0_0_2px_var(--color-ink)]" : "font-medium text-ink-2 hover:bg-ink/5 hover:text-ink",
          )}
        >
          {d} days
        </Link>
      ))}
    </nav>
  );
}

const DECISION_WORDS: [Decision, string][] = [
  ["shortlist", "shortlisted"],
  ["proceed", "advanced"],
  ["hold", "on hold"],
  ["reject", "rejected"],
];

function Figure({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-ink-2">{label}</dt>
      <dd className="text-title3 mt-1">{value}</dd>
      <dd className="text-caption mt-1 text-ink-3">{detail}</dd>
    </div>
  );
}

/** Six headline figures for the period, each against the period before it. */
export function Figures({ p }: { p: Pipeline }) {
  const { current: now, previous: before, window } = p;
  const days = window.days;
  const rate = completionRate(now.finished, now.lapsed);
  const prevRate = completionRate(before.finished, before.lapsed);
  const split = DECISION_WORDS.filter(([k]) => p.decisionsBy[k] > 0).map(([k, w]) => `${p.decisionsBy[k]} ${w}`);
  return (
    <dl className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-6 gap-y-6">
      <Figure label="Invited" value={String(now.invited)} detail={countDelta(now.invited, before.invited, days)} />
      <Figure label="Interviews finished" value={String(now.finished)} detail={countDelta(now.finished, before.finished, days)} />
      <Figure label="Completion rate" value={rate === null ? "No figure yet" : percent(rate)} detail={rateDelta(rate, prevRate, days)} />
      <Figure label="Time to finish, median" value={now.timeToFinish === null ? "No figure yet" : durationText(now.timeToFinish)} detail={durationDelta(now.timeToFinish, before.timeToFinish, days)} />
      <Figure label="Time to decision, median" value={now.timeToDecision === null ? "No figure yet" : durationText(now.timeToDecision)} detail={durationDelta(now.timeToDecision, before.timeToDecision, days)} />
      <Figure label="Decisions" value={String(now.decisions)} detail={split.length > 0 ? split.join(", ") : countDelta(now.decisions, before.decisions, days)} />
    </dl>
  );
}

/** Interviews finished per day: one column per day, 24px at most, a hairline grid at 0, half and the top. */
export function DailyChart({ p }: { p: Pipeline }) {
  const { daily, window } = p;
  const days = window.days;
  const total = daily.reduce((s, d) => s + d.count, 0);
  const busiest = daily.reduce((a, b) => (b.count > a.count ? b : a), daily[0]!);
  const top = axisTop(busiest.count);
  // Label today and every week (or two) back from it, so the labels line up with their columns.
  const every = days <= 7 ? 1 : days <= 30 ? 7 : 14;
  const labelled = (i: number) => (daily.length - 1 - i) % every === 0;
  const summary = `${total} ${total === 1 ? "interview" : "interviews"} finished in the last ${days} days${total > 0 ? `, the most on ${fullDay(busiest.day)} (${busiest.count})` : ""}.`;
  return (
    <figure className="min-w-0">
      <h3 className="text-callout">Interviews finished per day</h3>
      <figcaption className="text-caption text-ink-2">{summary}</figcaption>
      {total === 0 ? (
        <p className="text-body mt-6 text-ink-2">No interview was finished in the last {days} days.</p>
      ) : (
        <div className="mt-6 grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2">
          <div aria-hidden="true" className="text-caption relative h-40 text-right text-ink-3 tabular-nums">
            <span className="absolute right-0 top-0 -translate-y-1/2">{top}</span>
            <span className="absolute right-0 top-1/2 -translate-y-1/2">{top / 2}</span>
            <span className="absolute right-0 bottom-0 translate-y-1/2">0</span>
          </div>
          <div role="img" aria-label={summary} className="relative h-40">
            <div aria-hidden="true" className="absolute inset-x-0 top-0 border-t border-rule" />
            <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-rule" />
            <div aria-hidden="true" className="absolute inset-x-0 bottom-0 border-t border-rule" />
            <ol aria-hidden="true" className="absolute inset-0 flex items-end gap-0.5">
              {daily.map((d) => (
                <li key={d.day} className="group relative flex h-full min-w-0 flex-1 items-end justify-center">
                  <span
                    className="relative w-full max-w-6 rounded-t bg-ink transition-colors duration-200 group-hover:bg-ink-2"
                    style={{ height: d.count > 0 ? `max(2px, ${(d.count / top) * 100}%)` : 0 }}
                  >
                    <span className="text-caption pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 -translate-x-1/2 rounded-control bg-ink px-2 py-1 whitespace-nowrap text-surface opacity-0 shadow-[0_8px_30px_rgb(0_0_0/0.12)] transition-opacity duration-200 group-hover:opacity-100">
                      <span className="font-semibold tabular-nums">{d.count}</span> on {fullDay(d.day)}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <span />
          <ol aria-hidden="true" className="text-caption mt-2 flex h-5 gap-0.5 text-ink-3">
            {daily.map((d, i) => (
              <li key={d.day} className="relative min-w-0 flex-1">
                {labelled(i) && <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{i === daily.length - 1 ? "Today" : axisDay(d.day, days)}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}
      {total > 0 && (
        <Disclosure summary="Show as a table">
          <table className="text-body w-full max-w-sm">
            <thead className="text-caption text-ink-2">
              <tr>
                <th scope="col" className="py-2 text-left font-medium">Day</th>
                <th scope="col" className="py-2 text-right font-medium">Finished</th>
              </tr>
            </thead>
            <tbody>
              {daily.map((d) => (
                <tr key={d.day} className="border-t border-rule">
                  <td className="py-2">{fullDay(d.day)}</td>
                  <td className={cx("py-2 text-right tabular-nums", d.count === 0 && "text-ink-3")}>{d.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Disclosure>
      )}
    </figure>
  );
}

/** How far the interviews whose links went out in the period have got: one bar per step, as a share of those invited. */
export function Funnel({ p }: { p: Pipeline }) {
  const c = p.cohort;
  const days = p.window.days;
  const steps: [string, number][] = [
    ["Invited", c.invited],
    ["Started", c.started],
    ["Finished", c.finished],
    ["Decided", c.decided],
    ["Shortlisted or advanced", c.movedForward],
  ];
  return (
    <div className="min-w-0">
      <h3 className="text-callout">From invite to decision</h3>
      <p className="text-caption text-ink-2">Interviews whose link went out in the last {days} days, and how far they have got.</p>
      {c.invited === 0 ? (
        <p className="text-body mt-6 text-ink-2">Nobody was invited in the last {days} days.</p>
      ) : (
        <>
          <ul className="mt-6 grid grid-cols-[auto_minmax(4rem,1fr)_auto] items-center gap-x-4 gap-y-4">
            {steps.map(([label, n], i) => {
              const share = n / c.invited;
              return (
                <li key={label} className="col-span-3 grid grid-cols-subgrid items-center">
                  <span className="text-body">{label}</span>
                  <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-rule">
                    <span className="block h-full rounded-full bg-ink" style={{ width: `${share * 100}%` }} />
                  </span>
                  <span className="text-right whitespace-nowrap tabular-nums">
                    <span className="text-body font-medium">{n}</span>
                    {i > 0 && (
                      <span className="text-caption ml-2 inline-block w-9 text-ink-3">
                        {percent(share)}
                        <span className="sr-only"> of those invited</span>
                      </span>
                    )}
                    {i === 0 && <span className="ml-2 inline-block w-9" />}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="text-caption mt-6 text-ink-2">
            {c.open === 1 ? "1 link is" : `${c.open} links are`} still open. The completion rate above counts the interviews that finished, or ended without
            finishing, in these {days} days, whenever their link went out.
          </p>
        </>
      )}
    </div>
  );
}
