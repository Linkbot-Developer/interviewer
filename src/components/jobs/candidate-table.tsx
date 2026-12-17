"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { ReopenInterview } from "@/components/review/reopen-interview";
import { Button, LinkButton } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { StatusChip, type StatusKey } from "@/components/ui/status-chip";
import { timeFactorLabel } from "./adjustment-fields";
import type { CandidateRowView } from "./candidate-rows";
import { EditInvite } from "./edit-invite";

export type SortKey = "name" | "email" | "status" | "when" | "decision" | "activity";
export type Sort = { key: SortKey; dir: "asc" | "desc" } | null;

const STATUS_RANK: Partial<Record<StatusKey, number>> = { started: 0, connection_lost: 1, completed: 2, invited: 3, expired: 4, deleted_candidate: 9 };
const DECISION_RANK: Partial<Record<StatusKey, number>> = { no_decision: 0, shortlist: 1, proceed: 1, hold: 2, reject: 3 };
const text = (s: string | null) => (s ?? "￿").toLocaleLowerCase();
const KEY: Record<SortKey, (r: CandidateRowView) => string | number> = {
  name: (r) => text(r.name),
  email: (r) => text(r.email),
  status: (r) => STATUS_RANK[r.status] ?? 5,
  when: (r) => r.when?.at ?? Number.MAX_SAFE_INTEGER,
  decision: (r) => (r.decision ? (DECISION_RANK[r.decision] ?? 5) : 9),
  activity: (r) => r.lastActivity,
};

/** The rows in the chosen order; with no sort, the server's order (needs-you first, then newest). Ties keep the server's order. */
export function sortRows(rows: CandidateRowView[], sort: Sort): CandidateRowView[] {
  if (!sort) return rows;
  const key = KEY[sort.key];
  const sign = sort.dir === "asc" ? 1 : -1;
  return rows
    .map((r, i) => ({ r, i, k: key(r) }))
    .sort((a, b) => (a.k < b.k ? -sign : a.k > b.k ? sign : a.i - b.i))
    .map((x) => x.r);
}

/** Ascending, then descending, then back to the suggested order. Last activity starts with the newest. */
export function nextSort(sort: Sort, key: SortKey): Sort {
  const first = key === "activity" ? "desc" : "asc";
  if (sort?.key !== key) return { key, dir: first };
  return sort.dir === first ? { key, dir: first === "asc" ? "desc" : "asc" } : null;
}

const COLUMNS: { key: SortKey; label: string; className: string }[] = [
  { key: "email", label: "Email", className: "min-w-44 max-w-56" },
  { key: "status", label: "Status", className: "min-w-36" },
  { key: "when", label: "Expiry or date", className: "min-w-32" },
  { key: "decision", label: "Decision", className: "min-w-32" },
  { key: "activity", label: "Last activity", className: "min-w-28" },
];

const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const stamp = (ms: number) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function SortHeader({ label, k, sort, onSort, className, sticky }: { label: string; k: SortKey; sort: Sort; onSort: (k: SortKey) => void; className?: string; sticky?: boolean }) {
  const dir = sort?.key === k ? sort.dir : null;
  return (
    <th
      scope="col"
      aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}
      className={`${sticky ? "sticky left-0 z-[2] bg-sheet pl-0 shadow-[1px_0_0_var(--color-rule)]" : "px-3"} py-2 font-medium ${className ?? ""}`}
    >
      <button type="button" onClick={() => onSort(k)} className="inline-flex min-h-9 items-center gap-1 rounded-control text-left whitespace-nowrap hover:text-ink">
        {label}
        <Icon name="chev" size={14} className={dir ? (dir === "asc" ? "rotate-180" : "") : "opacity-30"} />
      </button>
    </th>
  );
}

/**
 * The candidates of a job as a table. Every header sorts (ascending, descending, then the suggested order). Long cells are cut to one
 * line, and the button before each name opens a row with everything else. Each row has at most one primary and one quiet button,
 * named for the person: "Review" or "View details" goes to the candidate page; "Edit" opens the invite's settings (name, email,
 * extra time, a new link, withdraw) while nobody has used it. Under 760px the table scrolls sideways with the name column fixed.
 */
export function CandidateTable({ rows, preview = 10 }: { rows: CandidateRowView[]; preview?: number }) {
  const [sort, setSort] = useState<Sort>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  const sorted = sortRows(rows, sort);
  const shown = all ? sorted : sorted.slice(0, preview);
  const onSort = (k: SortKey) => setSort((s) => nextSort(s, k));
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const span = COLUMNS.length + 2;

  return (
    <div>
      <div tabIndex={0} role="region" aria-label="Candidates table, scrolls sideways on narrow screens" className="relative overflow-x-auto">
        <table className="text-body w-full text-left">
          <caption className="sr-only">Candidates. The column buttons sort the table; the button before each name shows more about that person.</caption>
          <thead className="text-caption text-ink-2">
            <tr className="border-b border-rule">
              <SortHeader label="Name" k="name" sort={sort} onSort={onSort} sticky className="min-w-44 max-w-[45vw]" />
              {COLUMNS.map((c) => (
                <SortHeader key={c.key} label={c.label} k={c.key} sort={sort} onSort={onSort} className={c.className} />
              ))}
              <th scope="col" className="px-3 py-2 text-right font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const expanded = open.has(r.id);
              const detailId = `cand-more-${r.id}`;
              return (
                <Fragment key={r.id}>
                  <tr className="group border-b border-rule align-middle hover:bg-canvas">
                    <th scope="row" className="sticky left-0 z-[1] max-w-[45vw] bg-sheet py-2 pr-3 pl-0 font-medium shadow-[1px_0_0_var(--color-rule)] group-hover:bg-canvas">
                      <div className="flex min-w-0 items-center gap-1">
                        <button
                          type="button"
                          aria-expanded={expanded}
                          aria-controls={detailId}
                          aria-label={`${expanded ? "Hide" : "Show"} more about ${r.name}`}
                          onClick={() => toggle(r.id)}
                          className="inline-flex size-9 shrink-0 items-center justify-center rounded-control text-ink-2 hover:bg-canvas hover:text-ink"
                        >
                          <Icon name="chev" size={16} className={expanded ? "" : "-rotate-90"} />
                        </button>
                        {r.view ? (
                          <Link href={`/dashboard/candidates/${r.id}`} className="truncate underline-offset-4 hover:underline" title={r.name}>
                            {r.name}
                          </Link>
                        ) : (
                          <span className="truncate text-ink-2">{r.name}</span>
                        )}
                      </div>
                    </th>
                    <td className="max-w-56 px-3 py-2 text-ink-2">
                      <span className="block truncate" title={r.email ?? undefined}>
                        {r.email ?? "Data deleted"}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1">
                        <StatusChip status={r.status} />
                        {r.scorecardFailed && <StatusChip status="scorecard_failed" />}
                        {(r.demo || r.askedToType) && <Icon name="alert" size={14} className="text-attn" title="Needs attention: show more" />}
                      </div>
                    </td>
                    <td className="num px-3 py-2 whitespace-nowrap text-ink-2">{r.when?.text ?? "—"}</td>
                    <td className="px-3 py-2">{r.decision ? <StatusChip status={r.decision} /> : <span className="text-ink-3">—</span>}</td>
                    <td className="num px-3 py-2 whitespace-nowrap text-ink-2">
                      <time dateTime={new Date(r.lastActivity).toISOString()} title={stamp(r.lastActivity)}>
                        {day(r.lastActivity)}
                      </time>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end gap-2 [&>.ui-btn]:whitespace-nowrap">
                        {r.view && (
                          <LinkButton href={`/dashboard/candidates/${r.id}`} size="sm" variant={r.view.primary ? "primary" : "default"} aria-label={`${r.view.label} for ${r.name}`}>
                            {r.view.label}
                          </LinkButton>
                        )}
                        {r.reopen && <ReopenInterview candidateId={r.id} />}
                        {r.edit && r.email && <EditInvite candidateId={r.id} name={r.name} email={r.email} timeFactor={r.edit.canAdjust ? r.timeFactor : undefined} timing={r.timing} />}
                      </div>
                    </td>
                  </tr>
                  <tr id={detailId} hidden={!expanded} className="border-b border-rule">
                    <td colSpan={span} className="py-3 pl-10 pr-3">
                      <dl className="grid gap-x-6 gap-y-1 text-caption sm:grid-cols-[max-content_1fr]">
                        <dt className="text-ink-3">Email</dt>
                        <dd className="break-all">{r.email ?? "Data deleted"}</dd>
                        <dt className="text-ink-3">Last activity</dt>
                        <dd className="num">{stamp(r.lastActivity)}</dd>
                        {r.timeFactor !== 100 && (
                          <>
                            <dt className="text-ink-3">Extra time</dt>
                            <dd>{timeFactorLabel(r.timeFactor)}</dd>
                          </>
                        )}
                        {r.notes.map((n) => (
                          <dd key={n} className="sm:col-start-2">
                            {n}
                          </dd>
                        ))}
                        {r.demo && <dd className="font-medium text-attn sm:col-start-2">Demo scoring: the scorecard was made without a model.</dd>}
                        {r.askedToType && <dd className="font-medium text-attn sm:col-start-2">Asked to answer by typing. Interviews are spoken only, so get in touch with them.</dd>}
                      </dl>
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {sorted.length > shown.length && (
        <p className="mt-3">
          <Button size="sm" variant="quiet" onClick={() => setAll(true)}>
            Show {sorted.length - shown.length} more
          </Button>
        </p>
      )}
    </div>
  );
}
