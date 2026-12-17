import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordingPieces } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { logInfo } from "@/lib/log";
import { withinLimit } from "@/lib/rate-limit";
import { getCandidateSession } from "@/lib/interview/session";
import { addPiece, recordingAllowed, refused } from "@/lib/recording/candidate";

const body = z.object({ reason: z.enum(["unsupported", "no_type", "start_failed"]) });

/**
 * The candidate's browser cannot record from now on: it has no MediaRecorder, records none of the accepted types, or its
 * recorder would not start. The interview goes on; this leaves a marker row (state "unrecorded", no file) so the review page
 * says the recording failed instead of showing nothing. One marker per candidate is enough.
 */
export async function POST(request: Request) {
  const session = recordingAllowed(await getCandidateSession());
  if (refused(session)) return Response.json({ error: session.error }, { status: session.status });
  const parsed = body.safeParse(await readJson(request, 500));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const { db, candidate } = session;
  if (!(await withinLimit(db, `rec:${candidate.id}`, 40, 10 * 60 * 1000))) return Response.json({ error: "Too many requests." }, { status: 429 });

  const [marked] = await db
    .select({ id: recordingPieces.id })
    .from(recordingPieces)
    .where(and(eq(recordingPieces.candidateId, candidate.id), eq(recordingPieces.state, "unrecorded")))
    .limit(1);
  if (!marked && !(await addPiece(session, () => ({ state: "unrecorded" })))) return Response.json({ error: "Try again." }, { status: 409 });
  // The reason is for whoever reads the logs; the review page only needs to know that nothing more was recorded.
  logInfo("recording.unrecorded", "the candidate's browser cannot record", { reason: parsed.data.reason });
  return Response.json({ ok: true });
}
