import { llmBackend } from "@/lib/env";
import { activeMs, allowedMinutes, getCandidateSession, loadTurns } from "@/lib/interview/session";
import { initialState, publicState } from "@/lib/interview/state";

export async function GET() {
  const session = await getCandidateSession();
  if (!session) return Response.json({ error: "Session not found." }, { status: 401 });
  const { candidate, job, db } = session;
  const history = await loadTurns(db, candidate.id);
  const state = candidate.state ?? initialState();
  return Response.json(
    {
      status: candidate.status,
      endedReason: candidate.endedReason,
      state: publicState(state, job.guide, activeMs(candidate), allowedMinutes(job, candidate)),
      demo: llmBackend() === "none",
      turns: history.map((t) => ({ seq: t.seq, role: t.role, text: t.text })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
