import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { eq } from "drizzle-orm";
import { recordingPieces, settings } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { getCandidateSession } from "@/lib/interview/session";
import { ownPiece, recordingAllowed, refused } from "@/lib/recording/candidate";
import { MAX_PIECE_BYTES, baseType } from "@/lib/recording/config";
import { TTL_MARGIN_DAYS } from "@/lib/recording/process";
import { diskStore, getStore } from "@/lib/recording/store";

/** An upload token is good for this long: long enough for a slow connection, shorter than erasure's later folder sweep. */
const TOKEN_MS = 10 * 60 * 1000;

/**
 * Vercel Blob: the browser's `upload()` asks here for a token for one piece. The token is bound to that piece's path, its
 * content type and a size cap, and expires in ten minutes. No completion callback is used: the browser reports completion
 * to /recording/complete, which checks the file with head().
 */
export async function POST(request: Request) {
  const session = recordingAllowed(await getCandidateSession());
  if (refused(session)) return Response.json({ error: session.error }, { status: session.status });
  const store = getStore();
  if (store?.kind !== "blob") return Response.json({ error: "Not available." }, { status: 404 });
  const body = (await readJson(request, 4_000)) as HandleUploadBody | null;
  if (!body || typeof body !== "object" || body.type !== "blob.generate-client-token") return Response.json({ error: "Invalid request." }, { status: 400 });
  const [cfg] = await session.db.select({ retentionDays: settings.retentionDays }).from(settings).where(eq(settings.id, 1));

  try {
    const result = await handleUpload({
      request,
      body,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const piece = await ownPiece(session, clientPayload);
        if (!piece || piece.state !== "open" || !piece.rawPath || pathname !== piece.rawPath) throw new Error("refused");
        return {
          allowedContentTypes: [baseType(piece.mime ?? "")],
          maximumSizeInBytes: MAX_PIECE_BYTES,
          validUntil: Date.now() + TOKEN_MS,
          addRandomSuffix: false,
          allowOverwrite: true,
          ttlDays: (cfg?.retentionDays ?? 30) + TTL_MARGIN_DAYS,
        };
      },
    });
    return Response.json(result);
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
