import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { getRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { candidates, jobs } from "@/lib/db/schema";
import { slugify } from "@/lib/ids";
import { REPORT_HEADER } from "@/lib/report/schema";
import { sessionPacket, stagesPacket } from "@/lib/stages/export";

/**
 * Everything held about one candidate, as a JSON file. This is what the
 * recruiter sends when a candidate asks for a copy of their data. For a multi-stage
 * application the file also carries every other stage (see `stagesPacket`).
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await getRecruiter();
  if (!who) return Response.json({ error: "Not signed in" }, { status: 401 });
  const { id } = await params;
  const db = await getDb();
  const [candidate] = await db.select().from(candidates).where(eq(candidates.id, id));
  if (!candidate || candidate.deletedAt) return Response.json({ error: "Not found" }, { status: 404 });
  const [job] = await db.select().from(jobs).where(eq(jobs.id, candidate.jobId));
  const viewer = { email: who.email, userId: who.userId ?? null };
  const sections = await sessionPacket(db, viewer, candidate, job);
  const stagesPart = await stagesPacket(db, candidate, viewer);
  const packet = {
    notice: REPORT_HEADER,
    exportedAt: new Date().toISOString(),
    ...sections,
    // A multi-stage application: every stage with its own consent and notice version, under the same blindness as the review pages.
    // Absent for combined, single-stage and older sessions, whose copy is unchanged.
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
