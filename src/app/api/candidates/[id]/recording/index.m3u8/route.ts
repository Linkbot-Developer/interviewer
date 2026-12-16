import { buildPlaylist } from "@/lib/recording/playlist";
import { loadRecording, pieceUrl, recordingAccess } from "@/lib/recording/review";

/** The whole recording as one HLS playlist: every processed piece in order, each with its own init section. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await recordingAccess(id);
  if (access instanceof Response) return access;
  const rec = await loadRecording(access.db, id);
  if (rec.placed.length === 0) return Response.json({ error: "Not found" }, { status: 404 });
  return new Response(buildPlaylist(rec.placed, (pieceId) => pieceUrl(id, pieceId)), {
    headers: { "Content-Type": "application/vnd.apple.mpegurl", "Cache-Control": "private, no-store" },
  });
}
