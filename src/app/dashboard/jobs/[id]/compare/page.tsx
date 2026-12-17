import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { blindDecisionIds } from "@/components/jobs/blind-ids";
import { quoteCounts } from "@/components/jobs/compare-cells";
import { CompareTable, type CompareRowData } from "@/components/jobs/compare-table";
import { EmptyState } from "@/components/ui/empty-state";
import { LinkButton } from "@/components/ui/button";
import { Disclosure, Sheet } from "@/components/ui/sheet";
import { audit } from "@/lib/audit";
import { requireRecruiter } from "@/lib/auth";
import { comparison } from "@/lib/comparison";
import { getDb } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { BAND_LABELS, REPORT_HEADER } from "@/lib/report/schema";
import { getReviewView } from "@/lib/review/view";

export const metadata = { title: "Compare candidates" };

export default async function ComparePage({ params }: { params: Promise<{ id: string }> }) {
  const who = await requireRecruiter();
  const { id } = await params;
  const db = await getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
  if (!job) notFound();
  const viewer = { email: who.email, userId: who.userId ?? null };
  const { columns, rows } = await comparison(db, job, viewer);
  await audit(db, { actor: who.email, action: "comparison_viewed", jobId: id });

  const views = await Promise.all(rows.map((r) => (r.hasReport ? getReviewView(db, r.candidate.id, viewer) : null)));
  const assisted = rows.some((r) => r.aiVisible);
  const blindIds = await blindDecisionIds(db, rows.map((r) => r.candidate), viewer);

  const data: CompareRowData[] = rows.map((r, i) => {
    const quotesById = new Map(views[i]?.competencies.map((c) => [c.id, c.quotes]));
    const decisionHidden = blindIds.has(r.candidate.id);
    return {
      id: r.candidate.id,
      name: r.candidate.name,
      completedAt: r.candidate.completedAt,
      decision: decisionHidden ? null : r.candidate.decision,
      decisionHidden,
      scorecardFailed: r.candidate.reportStatus === "failed",
      demo: r.heuristic,
      cells: r.cells.map((cell) => {
        const quotes = quotesById.get(cell.competencyId);
        return {
          competencyId: cell.competencyId,
          yourScore: cell.reviewer,
          quotes: quotes ? quoteCounts(quotes) : null,
          ...(r.aiVisible ? { aiFigure: cell.ai } : {}),
        };
      }),
      ...(r.aiVisible ? { ai: { band: r.report?.band ?? null, weighted: r.report?.weightedScore ?? null } } : {}),
    };
  });

  return (
    <PageShell width="wide">
      <PageHeader
        title="Compare candidates"
        back={{ href: `/dashboard/jobs/${id}`, label: job.title }}
        subtitle={REPORT_HEADER}
        action={<LinkButton href={`/api/jobs/${id}/export`}>Export CSV</LinkButton>}
      />

      {rows.length === 0 ? (
        <Sheet>
          <EmptyState title="No completed interviews yet.">Candidates appear here after they finish.</EmptyState>
        </Sheet>
      ) : (
        <Sheet>
          <CompareTable columns={columns.map((c) => ({ id: c.id, name: c.name, weight: c.weight }))} rows={data} />
          <div className="mt-6">
            <Disclosure summary={<span className="text-callout">What the columns and labels mean</span>}>
              <p className="text-caption mb-3 max-w-prose text-ink-2">
                Candidates are listed alphabetically, not ranked.{" "}
                {assisted
                  ? "Each cell shows your score first, marked “You”, then the AI draft score from the transcript evidence."
                  : "“You” is your own score, 1 to 5. The AI’s scores show here once you have scored every competency of a candidate; open a candidate to read the evidence quotes."}
              </p>
              <dl className="text-caption grid gap-x-6 gap-y-3 sm:grid-cols-2">
                {columns.map((c) => (
                  <div key={c.id}>
                    <dt className="font-medium">{c.name}</dt>
                    <dd className="text-ink-2">{c.description}</dd>
                  </div>
                ))}
                {assisted &&
                  Object.values(BAND_LABELS).map((b) => (
                    <div key={b.label}>
                      <dt className="font-medium">{b.label}</dt>
                      <dd className="text-ink-2">{b.hint}</dd>
                    </div>
                  ))}
              </dl>
            </Disclosure>
          </div>
        </Sheet>
      )}
    </PageShell>
  );
}
