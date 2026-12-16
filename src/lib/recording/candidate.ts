import { and, eq } from "drizzle-orm";
import { recordingPieces, type RecordingPiece } from "@/lib/db/schema";
import type { CandidateSession } from "@/lib/interview/session";
import { END_GRACE_MS } from "./config";

export type RecordingRefusal = { status: number; error: string };

/**
 * The candidate's session (from getCandidateSession, which is strict: not erased, not cancelled), when it may add to its
 * recording: it agreed to be recorded at Join, and the interview is running or ended less than END_GRACE_MS ago.
 */
export function recordingAllowed(session: CandidateSession | null, now = Date.now()): CandidateSession | RecordingRefusal {
  if (!session) return { status: 401, error: "Session not found." };
  const c = session.candidate;
  if (c.kind !== "ai" || c.recording !== "on") return { status: 403, error: "This interview is not recorded." };
  if (c.status === "completed" && (!c.completedAt || now - c.completedAt.getTime() > END_GRACE_MS)) return { status: 410, error: "The interview has ended." };
  if (c.status !== "started" && c.status !== "completed") return { status: 409, error: "The interview has not started." };
  return session;
}

export const refused = (r: CandidateSession | RecordingRefusal): r is RecordingRefusal => "status" in r;

/** One of this candidate's pieces, by id. Never another candidate's: the id alone is not enough. */
export async function ownPiece(session: CandidateSession, pieceId: unknown): Promise<RecordingPiece | null> {
  if (typeof pieceId !== "string" || !/^[A-Za-z0-9_-]{6,40}$/.test(pieceId)) return null;
  const [piece] = await session.db
    .select()
    .from(recordingPieces)
    .where(and(eq(recordingPieces.id, pieceId), eq(recordingPieces.candidateId, session.candidate.id)));
  return piece ?? null;
}
