import { finalize, getCandidateSession } from "@/lib/interview/session";
import { triggerMaintenance } from "@/lib/maintenance-trigger";

export async function POST() {
  const session = await getCandidateSession();
  if (!session) return Response.json({ error: "Session not found." }, { status: 401 });
  await finalize(session.db, session.candidate, "candidate_ended");
  triggerMaintenance("candidate");
  return Response.json({ ok: true });
}
