import Link from "next/link";
import { and, count, desc, inArray, like } from "drizzle-orm";
import { AUDIT_GROUPS, actionsInGroup, auditActor, auditDetail, auditLabel, isAuditGroup, isErasedId } from "@/components/review/audit-labels";
import { Button, LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { StatusChip } from "@/components/ui/status-chip";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { auditLog, candidates, jobs } from "@/lib/db/schema";
import { formatDate } from "@/lib/format";

export const metadata = { title: "Audit" };

const PAGE = 200;

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ page?: string; group?: string; q?: string }> }) {
  await requireRecruiter();
  const db = await getDb();
  const sp = await searchParams;
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const group = isAuditGroup(sp.group) ? sp.group : null;
  const q = (sp.q ?? "").trim().slice(0, 80);

  const allCandidates = await db.select({ id: candidates.id, name: candidates.name }).from(candidates);
  const names = new Map(allCandidates.map((c) => [c.id, c.name]));
  const titles = new Map((await db.select({ id: jobs.id, title: jobs.title }).from(jobs)).map((j) => [j.id, j.title]));

  // The filter is a plain GET form: it works without script and the address can be shared.
  const conditions = [];
  if (group) conditions.push(inArray(auditLog.action, actionsInGroup(group)));
  let noMatch = false;
  if (q) {
    const ids = (await db.select({ id: candidates.id }).from(candidates).where(like(candidates.name, `%${q.replace(/[%_]/g, "")}%`))).map((c) => c.id);
    if (ids.length === 0) noMatch = true;
    else conditions.push(inArray(auditLog.candidateId, ids));
  }
  const where = conditions.length ? and(...conditions) : undefined;
  const [total] = noMatch ? [{ n: 0 }] : await db.select({ n: count() }).from(auditLog).where(where);
  const entryCount = total?.n ?? 0;
  const pages = Math.max(1, Math.ceil(entryCount / PAGE));
  const entries = noMatch ? [] : await db.select().from(auditLog).where(where).orderBy(desc(auditLog.createdAt), desc(auditLog.id)).limit(PAGE).offset((page - 1) * PAGE);

  const href = (p: number) => {
    const params = new URLSearchParams();
    if (group) params.set("group", group);
    if (q) params.set("q", q);
    if (p > 1) params.set("page", String(p));
    const qs = params.toString();
    return `/dashboard/audit${qs ? `?${qs}` : ""}`;
  };
  const filtered = Boolean(group || q);

  return (
    <PageShell width="wide">
      <PageHeader
        title="Audit"
        subtitle="Who viewed, scored or decided on each candidate, and when. Entries are kept after a candidate's data is deleted."
        action={
          /* A plain anchor: a Next link would prefetch the export route, and the export writes an audit entry. */
          <a className="ui-btn" href="/api/audit/export" download>Download all as CSV</a>
        }
      />

      <form method="get" action="/dashboard/audit" className="flex flex-wrap items-end gap-4">
        <div className="min-w-48 flex-1">
          <Field as="select" id="group" name="group" label="Show" defaultValue={group ?? ""}>
            <option value="">All activity</option>
            {(Object.keys(AUDIT_GROUPS) as (keyof typeof AUDIT_GROUPS)[]).map((g) => (
              <option key={g} value={g}>{AUDIT_GROUPS[g]}</option>
            ))}
          </Field>
        </div>
        <div className="min-w-48 flex-1">
          <Field id="q" name="q" type="search" label="Candidate name" defaultValue={q} maxLength={80} />
        </div>
        <div className="flex items-center gap-2">
          <Button>Filter</Button>
          {filtered && <LinkButton href="/dashboard/audit" variant="quiet">Clear</LinkButton>}
        </div>
      </form>

      <section aria-labelledby="entries">
        <h2 id="entries" className="text-caption mb-2 text-ink-3">
          <span className="num">{entryCount}</span> {entryCount === 1 ? "entry" : "entries"}, newest first
          {pages > 1 && (
            <>
              {" "}· page <span className="num">{page}</span> of <span className="num">{pages}</span>
            </>
          )}
        </h2>
        {entries.length === 0 ? (
          filtered ? (
            <EmptyState title="Nothing matches.">Try another group or a shorter name.</EmptyState>
          ) : (
            <EmptyState title="Nothing has been logged yet.">Entries appear here as people sign in, view candidates, score and decide.</EmptyState>
          )
        ) : (
          <ul className="ui-divide rounded-card bg-sheet px-4">
            {entries.map((e) => {
              const actor = auditActor(e.actor);
              const detail = auditDetail(e.action, e.detail);
              const erased = Boolean(e.candidateId) && (isErasedId(e.candidateId) || !names.has(e.candidateId!));
              return (
                <li key={e.id} className="py-4">
                  <p className="text-body">
                    <span className="font-medium">{auditLabel(e.action)}</span>
                    {detail && <span className="text-ink-2"> · {detail}</span>}
                  </p>
                  <p className="text-caption flex flex-wrap items-center gap-x-2 gap-y-1 text-ink-3">
                    <span className="num">{formatDate(e.createdAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span className="break-words [overflow-wrap:anywhere]">
                      {actor.text}
                      {actor.source ? ` (${actor.source})` : ""}
                    </span>
                    {e.candidateId && (
                      <>
                        <span aria-hidden="true">·</span>
                        {erased ? (
                          <span className="inline-flex items-center gap-2">
                            <StatusChip status="deleted_candidate" label="Erased candidate" />
                            {isErasedId(e.candidateId) && <span className="num">Ref {e.candidateId.slice("erased_".length, "erased_".length + 8)}</span>}
                          </span>
                        ) : (
                          <Link className="inline-flex min-h-6 items-center text-ink-2 underline underline-offset-2 hover:text-ink" href={`/dashboard/candidates/${e.candidateId}`}>{names.get(e.candidateId)}</Link>
                        )}
                      </>
                    )}
                    {e.jobId && (
                      <>
                        <span aria-hidden="true">·</span>
                        <Link className="inline-flex min-h-6 items-center text-ink-2 underline underline-offset-2 hover:text-ink" href={`/dashboard/jobs/${e.jobId}`}>{titles.get(e.jobId) ?? "A deleted job"}</Link>
                      </>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        {(page > 1 || page < pages) && (
          <nav aria-label="Pages" className="mt-4 flex gap-2">
            {page > 1 && <LinkButton href={href(page - 1)}>Newer</LinkButton>}
            {page < pages && <LinkButton href={href(page + 1)}>Older</LinkButton>}
          </nav>
        )}
      </section>
    </PageShell>
  );
}
