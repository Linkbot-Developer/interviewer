import { eq } from "drizzle-orm";
import { z } from "zod";
import { recordingPieces } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { getCandidateSession, type CandidateSession } from "@/lib/interview/session";
import { ownPiece, recordingAllowed, refused } from "@/lib/recording/candidate";
import { MAX_PIECE_BYTES, baseType } from "@/lib/recording/config";
import { diskStore, getStore, r2Store } from "@/lib/recording/store";

const LINK_SECONDS = 10 * 60;

const body = z.object({ pieceId: z.string().min(1).max(64), size: z.number().int().positive().max(MAX_PIECE_BYTES) });

const uploadRefused = (status = 403) => Response.json({ error: "Upload refused." }, { status });

/** This candidate's piece by id, only while it is still waiting for its file. */
async function openPiece(session: CandidateSession, pieceId: unknown) {
  const piece = await ownPiece(session, pieceId);
  if (piece?.state !== "open" || !piece.rawPath) return null;
  return { id: piece.id, rawPath: piece.rawPath, contentType: baseType(piece.mime ?? "") };
}

/** R2 storage: returns a link signed for one piece's path, content type and exact size. */
export async function POST(request: Request) {
  const session = recordingAllowed(await getCandidateSession());
  if (refused(session)) return Response.json({ error: session.error }, { status: session.status });
  const r2 = r2Store(getStore());
  if (!r2) return Response.json({ error: "Not available." }, { status: 404 });
  const parsed = body.safeParse(await readJson(request, 2_000));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const piece = await openPiece(session, parsed.data.pieceId);
  if (!piece) return uploadRefused();
  try {
    const url = await r2.presignUpload(piece.rawPath, piece.contentType, parsed.data.size, LINK_SECONDS);
    return Response.json({ url, contentType: piece.contentType }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return uploadRefused();
  }
}

/** Disk storage: the browser sends the piece here, streamed to disk with the same checks and size cap. */
export async function PUT(request: Request) {
  const session = recordingAllowed(await getCandidateSession());
  if (refused(session)) return Response.json({ error: session.error }, { status: session.status });
  const disk = diskStore(getStore());
  if (!disk) return Response.json({ error: "Not available." }, { status: 404 });
  const piece = await openPiece(session, new URL(request.url).searchParams.get("piece"));
  if (!piece) return uploadRefused();
  if (baseType(request.headers.get("content-type") ?? "") !== piece.contentType) return Response.json({ error: "Wrong content type." }, { status: 415 });
  if (Number(request.headers.get("content-length") ?? "0") > MAX_PIECE_BYTES) return Response.json({ error: "Too large." }, { status: 413 });
  if (!request.body) return Response.json({ error: "Empty upload." }, { status: 400 });
  try {
    const bytes = await disk.writeStream(piece.rawPath, request.body, MAX_PIECE_BYTES);
    if (bytes === 0) return Response.json({ error: "Empty upload." }, { status: 400 });
    const [still] = await session.db.select({ id: recordingPieces.id }).from(recordingPieces).where(eq(recordingPieces.id, piece.id));
    if (!still) {
      await disk.delete([piece.rawPath]);
      return uploadRefused(410);
    }
    return Response.json({ ok: true, bytes });
  } catch {
    return Response.json({ error: "Upload failed." }, { status: 413 });
  }
}
