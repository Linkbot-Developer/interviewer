import { elevenlabs } from "@ai-sdk/elevenlabs";
import { generateSpeech } from "ai";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { candidates, turns } from "@/lib/db/schema";
import { TTS_CHAR_BUDGET, capabilities, models, ttsBackend } from "@/lib/env";
import { readJson } from "@/lib/http";
import { getCandidateSession } from "@/lib/interview/session";
import { logError } from "@/lib/log";

const body = z.object({ text: z.string().trim().min(1).max(1200) });
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Speaks one sentence of the interviewer. It only voices text taken from the
 * interviewer's latest turn, within a per-interview character budget, so the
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

  const [last] = await db
    .select({ text: turns.text })
    .from(turns)
    .where(and(eq(turns.candidateId, candidate.id), eq(turns.role, "interviewer")))
    .orderBy(desc(turns.seq))
    .limit(1);
  if (!last || !squash(last.text).includes(text)) return Response.json({ error: "Nothing to speak." }, { status: 409 });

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
