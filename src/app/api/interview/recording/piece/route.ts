import { count, eq } from "drizzle-orm";
import { z } from "zod";
import { recordingPieces } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { withinLimit } from "@/lib/rate-limit";
import { getCandidateSession } from "@/lib/interview/session";
import { addPiece, recordingAllowed, refused } from "@/lib/recording/candidate";
import { MAX_PIECES, baseType, isUploadType } from "@/lib/recording/config";
import { getStore, pieceRawPath } from "@/lib/recording/store";

const body = z.object({ mime: z.string().min(5).max(80), hasVideo: z.boolean() });

/**
 * Registers the next piece of this candidate's recording and says how to upload it. The path is the server's; the
 * browser only ever names the piece by the id returned here.
 */
export async function POST(request: Request) {
  const session = recordingAllowed(await getCandidateSession());
  if (refused(session)) return Response.json({ error: session.error }, { status: session.status });
  const store = getStore();
  if (!store) return Response.json({ error: "Recording storage is not available." }, { status: 503 });
  const parsed = body.safeParse(await readJson(request, 1_000));
  if (!parsed.success || !isUploadType(baseType(parsed.data.mime))) return Response.json({ error: "Invalid request." }, { status: 400 });
  const { db, candidate } = session;

  if (!(await withinLimit(db, `rec:${candidate.id}`, 40, 10 * 60 * 1000))) return Response.json({ error: "Too many requests." }, { status: 429 });
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(recordingPieces).where(eq(recordingPieces.candidateId, candidate.id));
  if (n >= MAX_PIECES) return Response.json({ error: "The recording is full." }, { status: 409 });

  const ext = baseType(parsed.data.mime).endsWith("webm") ? "webm" : "mp4";
  const { mime, hasVideo } = parsed.data;
  const id = await addPiece(session, (pieceId) => ({ rawPath: pieceRawPath(candidate.id, pieceId, ext), mime, hasVideo, state: "open" }));
  if (!id) return Response.json({ error: "Try again." }, { status: 409 });
  return Response.json({ pieceId: id, upload: store.kind, path: pieceRawPath(candidate.id, id, ext) });
}
