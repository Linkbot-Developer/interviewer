import Link from "next/link";
import { cx } from "@/components/ui/cx";
import { Icon } from "@/components/ui/icon";
import { StatusChip } from "@/components/ui/status-chip";
import { completionRate, type JobHealth } from "@/lib/dashboard/stats";
import { ageText, percent, sinceText } from "./words";

const DAY = 86_400_000;
/** Review waiting this long is marked, so a stuck job stands out in the column. */
export const STALE_REVIEW_DAYS = 3;

const num = "py-3 pl-4 text-right align-middle tabular-nums whitespace-nowrap";
const quiet = (n: number) => (n === 0 ? "text-ink-3" : undefined);

/**
 * Every job as one row: its pipeline since it was created and what waits on it now. The title links to the job. Invited and
 * finished drop out under 64rem, where the completion rate carries them.
 */
export function JobsTable({ jobs, now }: { jobs: JobHealth[]; now: number }) {
  return (
    <div className="-mx-2 overflow-x-auto px-2">
      <table className="w-full min-w-[34rem] text-left">
        <thead className="text-caption text-ink-2">
          <tr>
            <th scope="col" className="py-2 font-medium">Job</th>
            <th scope="col" className="hidden py-2 pl-4 text-right font-medium lg:table-cell">Invited</th>
            <th scope="col" className="hidden py-2 pl-4 text-right font-medium lg:table-cell">Finished</th>
            <th scope="col" className="py-2 pl-4 text-right font-medium">Completion rate</th>
            <th scope="col" className="py-2 pl-4 text-right font-medium">To review</th>
            <th scope="col" className="py-2 pl-4 text-right font-medium">Waiting longest</th>
            <th scope="col" className="py-2 pl-4 text-right font-medium">Last activity</th>
          </tr>
        </thead>
        <tbody className="text-body">
          {jobs.map((j) => {
            const rate = completionRate(j.finished, j.unfinished);
            const waited = j.oldestWaitingAt === null ? null : now - j.oldestWaitingAt;
            return (
              <tr key={j.id} className="border-t border-rule">
                <th scope="row" className="py-3 align-middle font-normal">
                  <Link href={`/dashboard/jobs/${j.id}`} className="font-medium underline-offset-4 hover:underline">
                    {j.title}
                  </Link>
                  <div className="text-caption flex flex-wrap items-center gap-x-3 text-ink-2">
                    <span>
                      {j.seniority} · {j.lengthMinutes} min
                    </span>
                    {!j.published && <StatusChip status="draft" />}
                  </div>
                </th>
                <td className={cx(num, "hidden lg:table-cell", quiet(j.invited))}>{j.invited}</td>
                <td className={cx(num, "hidden lg:table-cell", quiet(j.finished))}>{j.finished}</td>
                <td className={num}>
                  {rate === null ? (
                    <span className="text-ink-3">Not yet</span>
                  ) : (
                    <span className="inline-flex items-center gap-2">
                      <span aria-hidden="true" className="h-1 w-12 overflow-hidden rounded-full bg-rule">
                        <span className="block h-full rounded-full bg-ink" style={{ width: `${rate * 100}%` }} />
                      </span>
                      <span className="w-10">{percent(rate)}</span>
                    </span>
                  )}
                </td>
                <td className={cx(num, quiet(j.toReview))}>{j.toReview}</td>
                <td className={num}>
                  {waited === null ? (
                    <span className="text-ink-3">Nobody</span>
                  ) : waited >= STALE_REVIEW_DAYS * DAY ? (
                    <span className="ui-chip ui-tone-attention">
                      <Icon name="clock" size={14} />
                      {ageText(waited)}
                    </span>
                  ) : (
                    ageText(waited)
                  )}
                </td>
                <td className={cx(num, j.lastActivityAt === null && "text-ink-3")}>{j.lastActivityAt === null ? "Nobody invited" : sinceText(j.lastActivityAt, now)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
