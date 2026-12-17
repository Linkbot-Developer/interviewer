import { desc } from "drizzle-orm";
import { recruiterOr401 } from "@/lib/api-guard";
import { audit } from "@/lib/audit";
import { csvDownload } from "@/lib/csv";
import { getDb } from "@/lib/db";
import { auditLog } from "@/lib/db/schema";

/** The whole audit log as CSV, newest first. */
export async function GET() {
  const who = await recruiterOr401();
  if (who instanceof Response) return who;
  const db = await getDb();
  const rows = await db.select().from(auditLog).orderBy(desc(auditLog.createdAt), desc(auditLog.id));
  await audit(db, { actor: who.email, action: "audit_exported", detail: `${rows.length} entries` });
  return csvDownload(
    [
      ["When (UTC)", "Who", "Action", "Candidate id", "Job id", "Detail"],
      ...rows.map((r) => [r.createdAt.toISOString(), r.actor, r.action, r.candidateId ?? "", r.jobId ?? "", r.detail ?? ""]),
    ],
    "audit-log.csv",
  );
}
