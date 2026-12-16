import { eq } from "drizzle-orm";
import { z } from "zod";
import { recordingPieces } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { getCandidateSession } from "@/lib/interview/session";
import { ownPiece, recordingAllowed, refused } from "@/lib/recording/candidate";
import { MAX_PIECE_BYTES, baseType } from "@/lib/recording/config";
import { diskStore, getStore, r2Store } from "@/lib/recording/store";

/** An upload link is good for this long: long enough for a slow connection, shorter than erasure's later folder sweep. */
const LINK_SECONDS = 10 * 60;

const Ask = z.object({ pieceId: z.string().min(1).max(64), size: z.number().int().positive().max(MAX_PIECE_BYTES) });

/**
 * Cloudflare R2: the browser asks here for a link to upload one piece to. The link is signed for that piece's path, its
 * content type and its exact size, and expires in ten minutes; R2 refuses any other upload with it. The browser then
 * reports completion to /recording/complete, which checks the file with head().
 */
export async function POST(request: Request) {
  const session = recordingAllowed(await getCandidateSession());
  if (refused(session)) return Response.json({ error: session.error }, { status: session.status });
  const r2 = r2Store(getStore());
  if (!r2) return Response.json({ error: "Not available." }, { status: 404 });
  const parsed = Ask.safeParse(await readJson(request, 2_000));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const piece = await ownPiece(session, parsed.data.pieceId);
  if (!piece || piece.state !== "open" || !piece.rawPath) return Response.json({ error: "Upload refused." }, { status: 403 });
  const contentType = baseType(piece.mime ?? "");
  try {
    const url = await r2.presignUpload(piece.rawPath, contentType, parsed.data.size, LINK_SECONDS);
    return Response.json({ url, contentType }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Upload refused." }, { status: 403 });
  }
}

/** Disk storage: the browser sends the piece here, streamed to disk with the same checks and size cap. */
export async function PUT(request: Request) {
  const session = recordingAllowed(await getCandidateSession());
  if (refused(session)) return Response.json({ error: session.error }, { status: session.status });
  const disk = diskStore(getStore());
  if (!disk) return Response.json({ error: "Not available." }, { status: 404 });
  const piece = await ownPiece(session, new URL(request.url).searchParams.get("piece"));
  if (!piece || piece.state !== "open" || !piece.rawPath) return Response.json({ error: "Upload refused." }, { status: 403 });
  const type = baseType(request.headers.get("content-type") ?? "");
  if (type !== baseType(piece.mime ?? "")) return Response.json({ error: "Wrong content type." }, { status: 415 });
  if (Number(request.headers.get("content-length") ?? "0") > MAX_PIECE_BYTES) return Response.json({ error: "Too large." }, { status: 413 });
  if (!request.body) return Response.json({ error: "Empty upload." }, { status: 400 });
  try {
    const bytes = await disk.writeStream(piece.rawPath, request.body, MAX_PIECE_BYTES);
    if (bytes === 0) return Response.json({ error: "Empty upload." }, { status: 400 });
    // An erasure that landed during the upload has deleted the row: the file goes too.
    const [still] = await session.db.select({ id: recordingPieces.id }).from(recordingPieces).where(eq(recordingPieces.id, piece.id));
    if (!still) {
      await disk.delete([piece.rawPath]);
      return Response.json({ error: "Upload refused." }, { status: 410 });
    }
    return Response.json({ ok: true, bytes });
  } catch {
    return Response.json({ error: "Upload failed." }, { status: 413 });
  }
}
