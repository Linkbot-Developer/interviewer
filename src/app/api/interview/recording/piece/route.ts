import { count, eq, max } from "drizzle-orm";
import { z } from "zod";
import { recordingPieces } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { newId } from "@/lib/ids";
import { withinLimit } from "@/lib/rate-limit";
import { getCandidateSession } from "@/lib/interview/session";
import { recordingAllowed, refused } from "@/lib/recording/candidate";
import { MAX_PIECES, baseType, isUploadType } from "@/lib/recording/config";
import { getStore, pieceRawPath } from "@/lib/recording/store";

const body = z.object({ mime: z.string().min(5).max(80), hasVideo: z.boolean() });

/**
 * Registers the next piece of this candidate's recording and says how to upload it. The path is the server's; the
 * browser only ever names the piece by the id returned here (and, for Blob, the path the token is bound to).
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
  // Two tabs (a rejoin) can race for the next number: the unique index refuses one, which then takes the next.
  for (let attempt = 0; attempt < 3; attempt++) {
    const [{ top } = { top: null }] = await db.select({ top: max(recordingPieces.seq) }).from(recordingPieces).where(eq(recordingPieces.candidateId, candidate.id));
    const id = newId();
    const rawPath = pieceRawPath(candidate.id, id, ext);
    try {
      await db.insert(recordingPieces).values({
        id,
        candidateId: candidate.id,
        seq: (top ?? -1) + 1,
        rawPath,
        mime: parsed.data.mime,
        hasVideo: parsed.data.hasVideo,
        state: "open",
        createdAt: new Date(),
      });
      return Response.json({ pieceId: id, upload: store.kind, path: rawPath });
    } catch {
      // seq taken; try the next one
    }
  }
  return Response.json({ error: "Try again." }, { status: 409 });
}
