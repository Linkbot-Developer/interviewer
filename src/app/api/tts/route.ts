import { and, desc, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/lib/db";
import { candidates, turns, type Candidate } from "@/lib/db/schema";
import { readSentence } from "@/lib/voice/sentence";
import { synthesize } from "@/lib/voice/tts";
import { TTS_CHAR_BUDGET, capabilities } from "@/lib/env";
import { readJson } from "@/lib/http";
import { getCandidateSession } from "@/lib/interview/session";
import { logError } from "@/lib/log";

const body = z.object({
  text: z.string().trim().min(1).max(1200),
  /** Number of the interviewer turn and the sentence's index in it, and the signature the turn stream issued for them. */
  seq: z.number().int().min(1).max(100_000),
  n: z.number().int().min(0).max(1_000),
  sig: z.string().min(1).max(128),
});
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The interview ended on its own goodbye, and `seq` is that goodbye. The engine marks the interview complete as soon as it
 * saves the goodbye, and the browser asks for each sentence only when the turn stream delivers it, so every request for the
 * goodbye arrives after completion. Only the engine ends an interview with the reason "completed".
 */
async function isGoodbye(db: Db, candidate: Candidate, seq: number): Promise<boolean> {
  if (candidate.status !== "completed" || candidate.endedReason !== "completed") return false;
  const [last] = await db.select({ seq: turns.seq }).from(turns).where(eq(turns.candidateId, candidate.id)).orderBy(desc(turns.seq)).limit(1);
  return last?.seq === seq;
}

/**
 * Speaks one sentence of the interviewer. It only voices a sentence the turn
 * stream signed for this candidate, within a per-interview character budget, so the
 * endpoint cannot be used as a general speech service. A finished interview voices its goodbye and nothing else.
 */
export async function POST(request: Request) {
  const session = await getCandidateSession();
  if (!session) return Response.json({ error: "Session not found." }, { status: 401 });
  if (!capabilities().serverTts) return Response.json({ error: "Server speech is not configured." }, { status: 501 });

  const parsed = body.safeParse(await readJson(request, 8_000));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const text = squash(parsed.data.text);
  const { db, candidate, job } = session;

  // Only a sentence this server signed for this candidate (as it streamed the reply) is spoken. The reply need not be saved yet.
  const kind = readSentence(parsed.data.sig, { candidateId: candidate.id, seq: parsed.data.seq, n: parsed.data.n, text });
  if (!kind) return Response.json({ error: "Nothing to speak." }, { status: 403 });
  if (candidate.status !== "started" && !(await isGoodbye(db, candidate, parsed.data.seq))) {
    return Response.json({ error: "Session not found." }, { status: 401 });
  }

  // Atomic: the budget check and the increment are one statement.
  const [charged] = await db
    .update(candidates)
    .set({ ttsChars: sql`${candidates.ttsChars} + ${text.length}` })
    .where(and(eq(candidates.id, candidate.id), lte(candidates.ttsChars, TTS_CHAR_BUDGET - text.length)))
    .returning({ id: candidates.id });
  if (!charged) return Response.json({ error: "Speech limit reached for this interview." }, { status: 429 });

  try {
    // The budget above is charged either way: it limits what one interview can ask for, whatever the voicing costs.
    const speech = await synthesize(text, job.language, { shared: kind === "shared" });
    return new Response(Buffer.from(speech.audio), {
      headers: { "Content-Type": speech.mediaType, "Cache-Control": "no-store" },
    });
  } catch (error) {
    logError("tts", error);
    return Response.json({ error: "Speech generation failed." }, { status: 502 });
  }
}
