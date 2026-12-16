import { and, eq } from "drizzle-orm";
import { after } from "next/server";
import { z } from "zod";
import { recordingPieces } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { logError } from "@/lib/log";
import { getCandidateSession } from "@/lib/interview/session";
import { ownPiece, recordingAllowed, refused } from "@/lib/recording/candidate";
import { END_GRACE_MS, MAX_PIECE_BYTES } from "@/lib/recording/config";
import { processPending, processPiece } from "@/lib/recording/process";
import { getStore } from "@/lib/recording/store";

// Processing a piece takes seconds (converting a Firefox piece is the slowest: under 6 s on one core in the spike).
export const maxDuration = 120;

const body = z.object({
  pieceId: z.string().min(6).max(40),
  /**
   * How long ago the piece stopped recording, by the browser's own clock (a difference, so clock skew does not matter). A
   * piece uploaded late (a slow connection, or after a reload) is still placed where it was recorded.
   */
  endedAgoMs: z.number().int().min(0).max(END_GRACE_MS + 6 * 60 * 60 * 1000).default(0),
  /**
   * Interviewer sentences that did not reach the recording's sound, with where in the piece they were said. The text and
   * signature are the ones the turn stream issued; the server speaks a sentence only if its signature checks out.
   */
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
    .max(40)
    .default([]),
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
  if (piece.state !== "open") return Response.json({ ok: true }); // a retried completion

  const file = await store.head(piece.rawPath).catch(() => null);
  if (!file || file.size === 0 || file.size > MAX_PIECE_BYTES) return Response.json({ error: "The upload did not arrive." }, { status: 409 });

  const [updated] = await session.db
    .update(recordingPieces)
    .set({ state: "uploaded", endedAt: new Date(Date.now() - parsed.data.endedAgoMs), bytes: file.size, unmixed: parsed.data.unmixed })
    .where(and(eq(recordingPieces.id, piece.id), eq(recordingPieces.state, "open")))
    .returning({ id: recordingPieces.id });
  if (!updated) return Response.json({ ok: true });

  // after() keeps the function alive for processing. This function ships ffmpeg, so it also retries a piece an earlier
  // run left waiting (one at a time): on Vercel there is no timer, and the daily cron would otherwise be the next try.
  after(() =>
    processPiece(session.db, piece.id)
      .then(() => processPending(session.db, { limit: 1 }))
      .then(() => undefined, (error) => logError("recording.process", error)),
  );
  return Response.json({ ok: true });
}
