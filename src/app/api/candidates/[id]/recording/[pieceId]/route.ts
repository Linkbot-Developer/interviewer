import { and, eq } from "drizzle-orm";
import { recordingPieces } from "@/lib/db/schema";
import { auditOncePerDay, recordingAccess } from "@/lib/recording/review";
import { getStore, storedFileResponse } from "@/lib/recording/store";

/** One processed piece, streamed from the private store with Range support. Audited once a day per viewer. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; pieceId: string }> }) {
  const { id, pieceId } = await params;
  const access = await recordingAccess(id);
  if (access instanceof Response) return access;
  const [piece] = await access.db
    .select({ path: recordingPieces.path, state: recordingPieces.state })
    .from(recordingPieces)
    .where(and(eq(recordingPieces.id, pieceId), eq(recordingPieces.candidateId, id)));
  if (!piece?.path || piece.state !== "ready") return Response.json({ error: "Not found" }, { status: 404 });
  const store = getStore();
  if (!store) return Response.json({ error: "Recording storage is not available." }, { status: 503 });

  const file = await store.read(piece.path, request.headers.get("range"));
  if (!file) return Response.json({ error: "Not found" }, { status: 404 });
  await auditOncePerDay(access.db, access.who.email, access.candidate, "recording_viewed");

  return storedFileResponse(file, { "Content-Type": file.contentType || "video/mp4" });
}
