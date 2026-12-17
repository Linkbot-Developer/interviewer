import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { getRecruiter } from "@/lib/auth";
import { comparison } from "@/lib/comparison";
import { toCsv } from "@/lib/csv";
import { getDb } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { BAND_LABELS, REPORT_HEADER } from "@/lib/report/schema";
import { slugify } from "@/lib/ids";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await getRecruiter();
  if (!who) return Response.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  const db = await getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
  if (!job) return Response.json({ error: "Not found" }, { status: 404 });

  // AI numbers follow the review rule (none in Rate first); the reviewer columns hold the exporting person's own ratings.
  const viewer = { email: who.email, userId: who.userId ?? null };
  // A job with stages exports one row per completed stage session, with the Application it belongs to and the Stage it is, and
  // one column per competency of the whole plan (each stage fills only its own). Any other job exports exactly as before.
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
  const body = rows.map(({ candidate, report, hasReport, heuristic, source, cells, stageNo }) => [
    candidate.name,
    candidate.email,
    ...(stages ? [candidate.applicationId ?? "", `${stageNo}: ${stages[stageNo - 1]!.title}`] : []),
    candidate.completedAt?.toISOString() ?? "",
    candidate.decision ?? "",
    candidate.decisionBy ?? "",
    candidate.decisionAt?.toISOString() ?? "",
    !hasReport ? (candidate.reportStatus === "failed" ? "generation failed" : candidate.reportStatus === "pending" ? "being generated" : "not generated") : heuristic ? "DEMO HEURISTIC, not an AI assessment" : (source ?? ""),
    report ? BAND_LABELS[report.band].label : "",
    report?.weightedScore ?? "",
    ...columns.flatMap((col) => {
      const c = cells.find((x) => x.competencyId === col.id);
      return [c?.ai ?? "", c?.reviewer ?? ""];
    }),
    candidate.note ?? "",
  ]);
  await audit(db, { actor: who.email, action: "csv_exported", jobId: id, detail: `${rows.length} candidate(s)` });

  const csv = toCsv([[REPORT_HEADER], [`Job: ${job.title}`], [], header, ...body]);
  return new Response("﻿" + csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slugify(job.title, "job")}-candidates.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
