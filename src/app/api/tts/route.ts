import { elevenlabs } from "@ai-sdk/elevenlabs";
import { generateSpeech } from "ai";
import { and, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { candidates } from "@/lib/db/schema";
import { verifySentence } from "@/lib/voice/sentence";
import { TTS_CHAR_BUDGET, capabilities, models, ttsBackend } from "@/lib/env";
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
 * Speaks one sentence of the interviewer. It only voices a sentence the turn
 * stream signed for this candidate, within a per-interview character budget, so the
 * endpoint cannot be used as a general speech service.
 */
export async function POST(request: Request) {
  const session = await getCandidateSession();
  if (!session || session.candidate.status !== "started") return Response.json({ error: "Session not found." }, { status: 401 });
  if (!capabilities().serverTts) return Response.json({ error: "Server speech is not configured." }, { status: 501 });

  const parsed = body.safeParse(await readJson(request, 8_000));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const text = squash(parsed.data.text);
  const { db, candidate, job } = session;

  // Only a sentence this server signed for this candidate (as it streamed the reply) is spoken. The reply need not be saved yet.
  if (!verifySentence(parsed.data.sig, { candidateId: candidate.id, seq: parsed.data.seq, n: parsed.data.n, text })) {
    return Response.json({ error: "Nothing to speak." }, { status: 403 });
  }

  // Atomic: the budget check and the increment are one statement.
  const [charged] = await db
    .update(candidates)
    .set({ ttsChars: sql`${candidates.ttsChars} + ${text.length}` })
    .where(and(eq(candidates.id, candidate.id), lte(candidates.ttsChars, TTS_CHAR_BUDGET - text.length)))
    .returning({ id: candidates.id });
  if (!charged) return Response.json({ error: "Speech limit reached for this interview." }, { status: 429 });

  try {
    const eleven = ttsBackend() === "elevenlabs";
    const result = await generateSpeech({
      model: eleven ? elevenlabs.speech(models.elevenLabsTts()) : models.tts(),
      text,
      voice: eleven ? models.elevenLabsVoice() : models.ttsVoice(),
      outputFormat: "mp3",
      language: job.language.slice(0, 2),
      abortSignal: AbortSignal.timeout(15_000),
    });
    return new Response(Buffer.from(result.audio.uint8Array), {
      headers: { "Content-Type": result.audio.mediaType || "audio/mpeg", "Cache-Control": "no-store" },
    });
  } catch (error) {
    logError("tts", error);
    return Response.json({ error: "Speech generation failed." }, { status: 502 });
  }
}
