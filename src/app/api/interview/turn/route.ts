import { z } from "zod";
import { ReceiptRejected, TurnConflict, runTurn } from "@/lib/interview/engine";
import { getCandidateSession } from "@/lib/interview/session";
import { readJson } from "@/lib/http";
import { logError } from "@/lib/log";

const body = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("answer"),
    text: z.string().trim().min(1).max(6000),
    durationMs: z.number().int().min(0).max(30 * 60 * 1000).optional(),
    source: z.literal("voice"),
    receipt: z.string().max(1024).optional(),
    replyTo: z.number().int().min(1).max(100_000).optional(),
  }),
  z.object({ kind: z.literal("continue") }),
]);

export async function POST(request: Request) {
  const session = await getCandidateSession();
  if (!session) return Response.json({ error: "Session not found." }, { status: 401 });
  if (session.candidate.status !== "started") return Response.json({ error: "The interview has ended." }, { status: 409 });

  const parsed = body.safeParse(await readJson(request, 40_000));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });

  try {
    const stream = await runTurn(session.db, session.candidate, session.job, parsed.data);
    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
    });
  } catch (error) {
    if (error instanceof ReceiptRejected || error instanceof TurnConflict) return Response.json({ error: error.message }, { status: 409 });
    logError("turn", error);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
