import { desc } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { getRecruiter } from "@/lib/auth";
import { toCsv } from "@/lib/csv";
import { getDb } from "@/lib/db";
import { auditLog } from "@/lib/db/schema";

/** The whole audit log as CSV, newest first. */
export async function GET() {
  const who = await getRecruiter();
  if (!who) return Response.json({ error: "Not signed in" }, { status: 401 });
  const db = await getDb();
  const rows = await db.select().from(auditLog).orderBy(desc(auditLog.createdAt), desc(auditLog.id));
  await audit(db, { actor: who.email, action: "audit_exported", detail: `${rows.length} entries` });
  const csv = toCsv([["When (UTC)", "Who", "Action", "Candidate id", "Job id", "Detail"], ...rows.map((r) => [r.createdAt.toISOString(), r.actor, r.action, r.candidateId ?? "", r.jobId ?? "", r.detail ?? ""])]);
  return new Response("\uFEFF" + csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="audit-log.csv"', "Cache-Control": "no-store" },
  });
}
