import { and, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/lib/db";
import { candidates, type Candidate } from "@/lib/db/schema";
import { readSentence } from "@/lib/voice/sentence";
import { synthesize } from "@/lib/voice/tts";
import { TTS_CHAR_BUDGET, capabilities } from "@/lib/env";
import { readJson } from "@/lib/http";
import { getCandidateSession, lastTurn } from "@/lib/interview/session";
import { logError } from "@/lib/log";

const body = z.object({
  text: z.string().trim().min(1).max(1200),
  seq: z.number().int().min(1).max(100_000),
  n: z.number().int().min(0).max(1_000),
  sig: z.string().min(1).max(128),
});

/** Whether `seq` is the last turn of an interview the engine completed, that is, its goodbye. */
async function isGoodbye(db: Db, candidate: Candidate, seq: number): Promise<boolean> {
  if (candidate.status !== "completed" || candidate.endedReason !== "completed") return false;
  return (await lastTurn(db, candidate.id))?.seq === seq;
}

/**
 * Speaks one interviewer sentence that the turn stream signed for this candidate, within the interview's character
 * budget. A finished interview voices its goodbye and nothing else.
 */
export async function POST(request: Request) {
  const session = await getCandidateSession();
  if (!session) return Response.json({ error: "Session not found." }, { status: 401 });
  if (!capabilities().serverTts) return Response.json({ error: "Server speech is not configured." }, { status: 501 });

  const parsed = body.safeParse(await readJson(request, 8_000));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const { seq, n, sig } = parsed.data;
  const text = parsed.data.text.replace(/\s+/g, " ").trim();
  const { db, candidate, job } = session;

  const kind = readSentence(sig, { candidateId: candidate.id, seq, n, text });
  if (!kind) return Response.json({ error: "Nothing to speak." }, { status: 403 });
  if (candidate.status !== "started" && !(await isGoodbye(db, candidate, seq))) {
    return Response.json({ error: "Session not found." }, { status: 401 });
  }

  const [charged] = await db
    .update(candidates)
    .set({ ttsChars: sql`${candidates.ttsChars} + ${text.length}` })
    .where(and(eq(candidates.id, candidate.id), lte(candidates.ttsChars, TTS_CHAR_BUDGET - text.length)))
    .returning({ id: candidates.id });
  if (!charged) return Response.json({ error: "Speech limit reached for this interview." }, { status: 429 });

  try {
    const speech = await synthesize(text, job.language, { shared: kind === "shared" });
    return new Response(Buffer.from(speech.audio), {
      headers: { "Content-Type": speech.mediaType, "Cache-Control": "no-store" },
    });
  } catch (error) {
    logError("tts", error);
    return Response.json({ error: "Speech generation failed." }, { status: 502 });
  }
}
