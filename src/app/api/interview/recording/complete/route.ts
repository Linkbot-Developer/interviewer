import { and, eq } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { recordingPieces } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { logError } from "@/lib/log";
import { getCandidateSession } from "@/lib/interview/session";
import { ownPiece, recordingAllowed, refused } from "@/lib/recording/candidate";
import { END_GRACE_MS, MAX_PIECE_BYTES, MAX_UNMIXED } from "@/lib/recording/config";
import { processPending, processPiece } from "@/lib/recording/process";
import { getStore } from "@/lib/recording/store";
import { saveWhole } from "@/lib/recording/whole";

export const maxDuration = 300;

const body = z.object({
  pieceId: z.string().min(6).max(40),
  endedAgoMs: z.number().int().min(0).max(END_GRACE_MS + 6 * 60 * 60 * 1000).default(0),
  unmixed: z
    .array(
      z.object({
        seq: z.number().int().min(1).max(100_000),
        n: z.number().int().min(0).max(1_000),
        sig: z.string().min(1).max(128),
        text: z.string().min(1).max(1200),
        offsetMs: z.number().min(0).max(30 * 60 * 1000),
      }),
    )
    .max(MAX_UNMIXED)
    .default([]),
  empty: z.literal(true).optional(),
});

/** The browser finished uploading a piece. The file is checked in the store, then processed after the response. */
export async function POST(request: Request) {
  const session = recordingAllowed(await getCandidateSession());
  if (refused(session)) return Response.json({ error: session.error }, { status: session.status });
  const store = getStore();
  if (!store) return Response.json({ error: "Recording storage is not available." }, { status: 503 });
  const parsed = body.safeParse(await readJson(request, 64_000));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const piece = await ownPiece(session, parsed.data.pieceId);
  if (!piece?.rawPath) return Response.json({ error: "Not found." }, { status: 404 });
  const { db, candidate } = session;

  if (parsed.data.empty) {
    if (piece.state === "open" && (await store.head(piece.rawPath).catch(() => undefined)) === null) {
      await db.delete(recordingPieces).where(and(eq(recordingPieces.id, piece.id), eq(recordingPieces.state, "open")));
      after(() => saveWhole(db, candidate.id).then(() => undefined, (error) => logError("recording.whole", error)));
    }
    return Response.json({ ok: true });
  }
  if (piece.state !== "open") return Response.json({ ok: true });

  const file = await store.head(piece.rawPath).catch(() => null);
  if (!file || file.size === 0 || file.size > MAX_PIECE_BYTES) return Response.json({ error: "The upload did not arrive." }, { status: 409 });

  const [updated] = await db
    .update(recordingPieces)
    .set({ state: "uploaded", endedAt: new Date(Date.now() - parsed.data.endedAgoMs), bytes: file.size, unmixed: parsed.data.unmixed })
    .where(and(eq(recordingPieces.id, piece.id), eq(recordingPieces.state, "open")))
    .returning({ id: recordingPieces.id });
  if (!updated) return Response.json({ ok: true });

  after(async () => {
    await processPiece(db, piece.id).catch((error) => logError("recording.process", error));
    await saveWhole(db, candidate.id).catch((error) => logError("recording.whole", error));
    await processPending(db, { limit: 1 }).catch((error) => logError("recording.process", error));
  });
  return Response.json({ ok: true });
}
