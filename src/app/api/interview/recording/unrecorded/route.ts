import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordingPieces } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { logInfo } from "@/lib/log";
import { getCandidateSession } from "@/lib/interview/session";
import { addPiece, recordingAllowed, refused, withinRecordingLimit } from "@/lib/recording/candidate";

const body = z.object({ reason: z.enum(["unsupported", "no_type", "start_failed"]) });

/** The candidate's browser cannot record: leaves one "unrecorded" marker row per candidate so the review page can say so. */
export async function POST(request: Request) {
  const session = recordingAllowed(await getCandidateSession());
  if (refused(session)) return Response.json({ error: session.error }, { status: session.status });
  const parsed = body.safeParse(await readJson(request, 500));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const { db, candidate } = session;
  if (!(await withinRecordingLimit(session))) return Response.json({ error: "Too many requests." }, { status: 429 });

  const [marked] = await db
    .select({ id: recordingPieces.id })
    .from(recordingPieces)
    .where(and(eq(recordingPieces.candidateId, candidate.id), eq(recordingPieces.state, "unrecorded")))
    .limit(1);
  if (!marked && !(await addPiece(session, () => ({ state: "unrecorded" })))) return Response.json({ error: "Try again." }, { status: 409 });
  logInfo("recording.unrecorded", "the candidate's browser cannot record", { reason: parsed.data.reason });
  return Response.json({ ok: true });
}
