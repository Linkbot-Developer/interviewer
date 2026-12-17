import { recruiterOr401 } from "@/lib/api-guard";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { loadCandidate, loadJob } from "@/lib/db/load";
import { slugify } from "@/lib/ids";
import { REPORT_HEADER } from "@/lib/report/schema";
import { sessionPacket, stagesPacket } from "@/lib/stages/export";

/** Everything held about one candidate, and every other stage of their application, as a JSON file. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await recruiterOr401();
  if (who instanceof Response) return who;
  const { id } = await params;
  const db = await getDb();
  const candidate = await loadCandidate(db, id);
  if (!candidate || candidate.deletedAt) return Response.json({ error: "Not found" }, { status: 404 });
  const job = await loadJob(db, candidate.jobId);
  const viewer = { email: who.email, userId: who.userId ?? null };
  const sections = await sessionPacket(db, viewer, candidate, job);
  const stagesPart = await stagesPacket(db, candidate, viewer);
  const packet = {
    notice: REPORT_HEADER,
    exportedAt: new Date().toISOString(),
    ...sections,
    ...(stagesPart ?? {}),
  };
  await audit(db, { actor: who.email, action: "candidate_data_exported", candidateId: id, jobId: candidate.jobId });
  return new Response(JSON.stringify(packet, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slugify(candidate.name, "candidate")}-data.json"`,
      "Cache-Control": "no-store",
    },
  });
}
