import { and, eq, max } from "drizzle-orm";
import { recordingPieces, type RecordingPiece } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { CandidateSession } from "@/lib/interview/session";
import { withinLimit } from "@/lib/rate-limit";
import { END_GRACE_MS } from "./config";

type RecordingRefusal = { status: number; error: string };

/** The session when it may add to its recording, otherwise the HTTP refusal. */
export function recordingAllowed(session: CandidateSession | null, now = Date.now()): CandidateSession | RecordingRefusal {
  if (!session) return { status: 401, error: "Session not found." };
  const c = session.candidate;
  if (c.kind !== "ai" || c.recording !== "on") return { status: 403, error: "This interview is not recorded." };
  if (c.status === "completed" && (!c.completedAt || now - c.completedAt.getTime() > END_GRACE_MS)) return { status: 410, error: "The interview has ended." };
  if (c.status !== "started" && c.status !== "completed") return { status: 409, error: "The interview has not started." };
  return session;
}

export const refused = (r: CandidateSession | RecordingRefusal): r is RecordingRefusal => "status" in r;

/** Counts one recording request for this candidate: at most 40 per 10 minutes. */
export const withinRecordingLimit = ({ db, candidate }: CandidateSession) => withinLimit(db, `rec:${candidate.id}`, 40, 10 * 60 * 1000);

type NewPiece = Omit<typeof recordingPieces.$inferInsert, "id" | "candidateId" | "seq" | "createdAt">;

/** Adds the next row of this candidate's recording and returns its id, or null after three tries. */
export async function addPiece(session: CandidateSession, fields: (id: string) => NewPiece): Promise<string | null> {
  const { db, candidate } = session;
  for (let attempt = 0; attempt < 3; attempt++) {
    const [{ top } = { top: null }] = await db.select({ top: max(recordingPieces.seq) }).from(recordingPieces).where(eq(recordingPieces.candidateId, candidate.id));
    const id = newId();
    try {
      await db.insert(recordingPieces).values({ ...fields(id), id, candidateId: candidate.id, seq: (top ?? -1) + 1, createdAt: new Date() });
      return id;
    } catch {}
  }
  return null;
}

/** This candidate's piece with this id, or null. */
export async function ownPiece(session: CandidateSession, pieceId: unknown): Promise<RecordingPiece | null> {
  if (typeof pieceId !== "string" || !/^[A-Za-z0-9_-]{6,40}$/.test(pieceId)) return null;
  const [piece] = await session.db
    .select()
    .from(recordingPieces)
    .where(and(eq(recordingPieces.id, pieceId), eq(recordingPieces.candidateId, session.candidate.id)));
  return piece ?? null;
}
