import { elevenlabs } from "@ai-sdk/elevenlabs";
import { generateSpeech } from "ai";
import { models, ttsBackend } from "@/lib/env";

type Speech = { audio: Uint8Array; mediaType: string };

/**
 * The interviewer's voice: one sentence as encoded audio, from the configured server speech backend. Used by /api/tts
 * while the interview runs, and by the recording when it recreates a sentence the browser spoke itself.
 *
 * A `shared` sentence (one every candidate of the job hears word for word, as the turn stream signed it) is made once
 * and kept in this server's memory, so the next candidate who hears it costs nothing to voice. Nothing else is kept.
 */
export async function synthesize(text: string, language: string, opts: { timeoutMs?: number; shared?: boolean } = {}): Promise<Speech> {
  const eleven = ttsBackend() === "elevenlabs";
  const model = eleven ? models.elevenLabsTts() : models.tts();
  const voice = eleven ? models.elevenLabsVoice() : models.ttsVoice();
  const speak = async (): Promise<Speech> => {
    const result = await generateSpeech({
      model: eleven ? elevenlabs.speech(model) : model,
      text,
      voice,
      outputFormat: "mp3",
      language: language.slice(0, 2),
      abortSignal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
    return { audio: result.audio.uint8Array, mediaType: result.audio.mediaType || "audio/mpeg" };
  };
  if (!opts.shared) return speak();
  return sharedSpeech(JSON.stringify([eleven, model, voice, language.slice(0, 2), text]), speak);
}

/** Enough for the questions of many jobs (a sentence is 30 to 150 KB of MP3); the least recently used goes first. */
const SHARED_MAX_BYTES = 32 * 1024 * 1024;
const shared = new Map<string, { speech: Promise<Speech>; bytes: number }>();
let sharedBytes = 0;

/** One synthesis per key, also for requests that arrive while it is still running. A failed one is not kept. */
async function sharedSpeech(key: string, speak: () => Promise<Speech>): Promise<Speech> {
  const hit = shared.get(key);
  if (hit) {
    shared.delete(key);
    shared.set(key, hit);
    return hit.speech;
  }
  const entry = { speech: speak(), bytes: 0 };
  shared.set(key, entry);
  try {
    const speech = await entry.speech;
    if (shared.get(key) === entry) {
      entry.bytes = speech.audio.byteLength;
      sharedBytes += entry.bytes;
      for (const [k, e] of shared) {
        if (sharedBytes <= SHARED_MAX_BYTES) break;
        shared.delete(k);
        sharedBytes -= e.bytes;
      }
    }
    return speech;
  } catch (error) {
    if (shared.get(key) === entry) shared.delete(key);
    throw error;
  }
}
