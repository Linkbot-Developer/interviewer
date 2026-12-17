import { recruiterOr401 } from "@/lib/api-guard";
import { audit } from "@/lib/audit";
import { comparison } from "@/lib/comparison";
import { csvDownload } from "@/lib/csv";
import { getDb } from "@/lib/db";
import { loadJob } from "@/lib/db/load";
import { BAND_LABELS, REPORT_HEADER } from "@/lib/report/schema";
import { slugify } from "@/lib/ids";

type ComparisonRow = Awaited<ReturnType<typeof comparison>>["rows"][number];

function scoreSource({ candidate, hasReport, heuristic, source }: ComparisonRow): string {
  if (hasReport) return heuristic ? "DEMO HEURISTIC, not an AI assessment" : (source ?? "");
  if (candidate.reportStatus === "failed") return "generation failed";
  if (candidate.reportStatus === "pending") return "being generated";
  return "not generated";
}

/** The job's candidates as CSV: one row per candidate, or per completed stage session for a multi-stage job. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await recruiterOr401();
  if (who instanceof Response) return who;
  const { id } = await params;
  const db = await getDb();
  const job = await loadJob(db, id);
  if (!job) return Response.json({ error: "Not found" }, { status: 404 });

  const viewer = { email: who.email, userId: who.userId ?? null };
  const stages = job.stageMode !== "combined" && job.stages && job.stages.length > 1 ? job.stages : null;
  const runs = stages ? await Promise.all(stages.map((_, i) => comparison(db, job, viewer, { stageIndex: i }))) : [await comparison(db, job, viewer)];
  const columns = stages ? [...new Map(runs.flatMap((r) => r.columns).map((c) => [c.id, c])).values()] : runs[0]!.columns;
  const rows = runs.flatMap((r, i) => r.rows.map((row) => ({ ...row, stageNo: i + 1 })));
  const header = [
    "Candidate", "Email", ...(stages ? ["Application", "Stage"] : []), "Completed at", "Reviewer decision", "Decided by", "Decided at",
    "Score source", "Evidence summary (AI)", "Weighted score (AI)",
    ...columns.flatMap((c) => [`${c.name} (AI)`, `${c.name} (reviewer)`]),
    "Reviewer note",
  ];
  const body = rows.map((row) => {
    const { candidate, report, cells, stageNo } = row;
    const cellById = new Map(cells.map((c) => [c.competencyId, c]));
    return [
      candidate.name,
      candidate.email,
      ...(stages ? [candidate.applicationId ?? "", `${stageNo}: ${stages[stageNo - 1]!.title}`] : []),
      candidate.completedAt?.toISOString() ?? "",
      candidate.decision ?? "",
      candidate.decisionBy ?? "",
      candidate.decisionAt?.toISOString() ?? "",
      scoreSource(row),
      report ? BAND_LABELS[report.band].label : "",
      report?.weightedScore ?? "",
      ...columns.flatMap((col) => {
        const c = cellById.get(col.id);
        return [c?.ai ?? "", c?.reviewer ?? ""];
      }),
      candidate.note ?? "",
    ];
  });
  await audit(db, { actor: who.email, action: "csv_exported", jobId: id, detail: `${rows.length} candidate(s)` });

  return csvDownload([[REPORT_HEADER], [`Job: ${job.title}`], [], header, ...body], `${slugify(job.title, "job")}-candidates.csv`);
}
