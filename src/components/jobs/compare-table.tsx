import Link from "next/link";
import { BandChip } from "@/components/status";
import { StatusChip } from "@/components/ui/status-chip";
import { Icon } from "@/components/ui/icon";
import { formatDay } from "@/lib/format";
import type { Band } from "@/lib/report/schema";
import { decisionKey, quoteLabel, type RecordedDecision } from "./compare-cells";

export type CompareCell = {
  competencyId: string;
  /** This reviewer's own score, or null when they have not rated it. */
  yourScore: number | null;
  quotes: { verified: number; unverified: number } | null;
  /** The AI's draft score. Present only when the job is Assisted. */
  aiFigure?: number | null;
};

export type CompareRowData = {
  id: string;
  name: string;
  completedAt: Date | null;
  decision: RecordedDecision | null;
  /** True for a blind second rater: no decision chip at all, not even "No decision yet". */
  decisionHidden?: boolean;
  scorecardFailed: boolean;
  /** Demo scoring, without a model. Shown even when AI figures are hidden. */
  demo: boolean;
  cells: CompareCell[];
  /** Present only when the job is Assisted: the AI-prepared summary and weighted score. */
  ai?: { band: Band | null; weighted: number | null };
};

type Column = { id: string; name: string; weight: number };

function YourScore({ score }: { score: number | null }) {
  return score === null ? (
    <span className="text-ink-3">Not scored yet</span>
  ) : (
    <span className="num font-semibold">
      <span className="mr-1 text-caption font-normal text-ink-3">You</span>
      {score}
    </span>
  );
}

function AiFigure({ value }: { value: number | null | undefined }) {
  if (value === undefined) return null;
  return <span className="num block text-caption text-ink-2">{value === null ? "AI draft: not enough evidence" : `AI draft ${value}`}</span>;
}

/**
 * One row per candidate, in the order given (alphabetical, never ranked: no sort, no totals). A cell is the
 * reviewer's own score and the count of quotes found word for word. AI figures and the AI-prepared summary
 * are drawn only when the rows carry them, which is only in an Assisted job. From 760px a table with a
 * sticky first column (at most 40vw, so a long name wraps); under that, one block per candidate.
 */
export function CompareTable({ columns, rows }: { columns: Column[]; rows: CompareRowData[] }) {
  const withAi = rows.some((r) => r.ai);
  return (
    <>
      <div className="hidden min-[760px]:block">
        <p className="text-caption mb-2 text-ink-3">Scroll sideways to see every competency.</p>
        <div tabIndex={0} role="region" aria-label="Comparison table, scrolls sideways" className="ui-fill overflow-x-auto border-r border-edge">
          <table className="text-body w-full text-left">
            <caption className="sr-only">Candidates and their scores for each competency</caption>
            <thead className="text-caption text-ink-2">
              <tr className="border-b border-rule">
                <th scope="col" className="sticky left-0 z-[1] max-w-[40vw] bg-sheet py-3 pr-4 pl-0 font-medium">
                  Candidate
                </th>
                <th scope="col" className="px-3 py-3 font-medium">
                  Decision
                </th>
                {columns.map((c) => (
                  <th key={c.id} scope="col" className="min-w-28 px-3 py-3 font-medium">
                    {c.name}
                    <span className="block text-caption font-normal text-ink-3">weight {c.weight}</span>
                  </th>
                ))}
                {withAi && (
                  <th scope="col" className="min-w-32 px-3 py-3 font-medium">
                    AI-prepared summary
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {rows.map((r) => (
                <tr key={r.id} className="align-top">
                  <th scope="row" className="sticky left-0 z-[1] max-w-[40vw] bg-sheet py-3 pr-4 pl-0 font-medium break-words">
                    <Link className="underline decoration-1 underline-offset-4" href={`/dashboard/candidates/${r.id}`}>
                      {r.name}
                    </Link>
                    <span className="block text-caption font-normal text-ink-3">{r.completedAt ? `Completed ${formatDay(r.completedAt)}` : ""}</span>
                    {r.demo && <DemoNote />}
                  </th>
                  <td className="px-3 py-3">
                    {r.decisionHidden ? <span className="text-ink-3">Hidden while you rate</span> : <StatusChip status={decisionKey(r.decision)} />}
                    {r.scorecardFailed && (
                      <div className="mt-1">
                        <StatusChip status="scorecard_failed" />
                      </div>
                    )}
                  </td>
                  {r.cells.map((cell) => (
                    <td key={cell.competencyId} className="px-3 py-3">
                      <YourScore score={cell.yourScore} />
                      {cell.quotes && <span className="block text-caption text-ink-2">{quoteLabel(cell.quotes)}</span>}
                      <AiFigure value={cell.aiFigure} />
                    </td>
                  ))}
                  {withAi && (
                    <td className="px-3 py-3">
                      {r.ai?.band ? <BandChip band={r.ai.band} /> : <span className="text-ink-3">No score yet</span>}
                      {r.ai?.weighted != null && <span className="num mt-1 block text-caption text-ink-2">AI score (weighted) {r.ai.weighted.toFixed(2)}</span>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <ul className="space-y-6 min-[760px]:hidden">
        {rows.map((r) => (
          <li key={r.id} className="border-t border-rule pt-4 first:border-t-0 first:pt-0">
            <h3 className="text-callout break-words">
              <Link className="underline decoration-1 underline-offset-4" href={`/dashboard/candidates/${r.id}`}>
                {r.name}
              </Link>
            </h3>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {!r.decisionHidden && <StatusChip status={decisionKey(r.decision)} />}
              {r.scorecardFailed && <StatusChip status="scorecard_failed" />}
              {r.ai?.band && <BandChip band={r.ai.band} />}
            </div>
            {r.demo && <DemoNote />}
            <dl className="text-caption mt-3 space-y-2">
              {r.cells.map((cell, i) => (
                <div key={cell.competencyId} className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <dt className="min-w-0 text-ink-2">{columns[i]?.name}</dt>
                  <dd className="text-right">
                    <YourScore score={cell.yourScore} />
                    {cell.quotes && <span className="block text-caption text-ink-2">{quoteLabel(cell.quotes)}</span>}
                    <AiFigure value={cell.aiFigure} />
                  </dd>
                </div>
              ))}
              {r.ai?.weighted != null && (
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-2">AI score (weighted)</dt>
                  <dd className="num">{r.ai.weighted.toFixed(2)}</dd>
                </div>
              )}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function DemoNote() {
  return (
    <span className="mt-1 inline-flex items-center gap-1 text-caption font-medium text-attn">
      <Icon name="alert" size={14} />
      Demo scoring
    </span>
  );
}
