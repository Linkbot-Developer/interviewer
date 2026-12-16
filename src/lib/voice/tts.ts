import { elevenlabs } from "@ai-sdk/elevenlabs";
import { generateSpeech } from "ai";
import { models, ttsBackend } from "@/lib/env";

/**
 * The interviewer's voice: one sentence as encoded audio, from the configured server speech backend. Used by /api/tts
 * while the interview runs, and by the recording when it recreates a sentence the browser spoke itself.
 */
export async function synthesize(text: string, language: string, timeoutMs = 15_000): Promise<{ audio: Uint8Array; mediaType: string }> {
  const eleven = ttsBackend() === "elevenlabs";
  const result = await generateSpeech({
    model: eleven ? elevenlabs.speech(models.elevenLabsTts()) : models.tts(),
    text,
    voice: eleven ? models.elevenLabsVoice() : models.ttsVoice(),
    outputFormat: "mp3",
    language: language.slice(0, 2),
    abortSignal: AbortSignal.timeout(timeoutMs),
  });
  return { audio: result.audio.uint8Array, mediaType: result.audio.mediaType || "audio/mpeg" };
}
