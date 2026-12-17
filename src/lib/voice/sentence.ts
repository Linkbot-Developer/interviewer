import { createHmac, timingSafeEqual } from "node:crypto";
import { sessionSecretOk } from "@/lib/env";

// A sentence signature is the server's statement "I streamed exactly this sentence, as sentence n of
// interviewer turn seq, to this candidate". The turn stream issues it as the sentence completes, so
// /api/tts can speak it before the reply is saved, and can speak nothing else.

const PURPOSE = "interviewer/tts-sentence/v1";

export type SentenceClaim = {
  candidateId: string;
  seq: number;
  n: number;
  text: string;
  /** Words every candidate of the job hears verbatim (a guide question, the fixed goodbye): their audio may be reused. */
  shared?: boolean;
};

/** Which sentence the signature vouches for: words of this interview only, or words every candidate of the job hears. */
export type SentenceKind = "private" | "shared";

/** Whitespace-insensitive, the same normalisation on both sides. */
export const squashSentence = (s: string) => s.replace(/\s+/g, " ").trim();

/** A key of its own: neither the cookie key nor the STT receipt key can produce or accept these. */
function sentenceKey(): Buffer | null {
  if (!sessionSecretOk()) return null;
  return createHmac("sha256", process.env.SESSION_SECRET!.trim()).update(PURPOSE).digest();
}

// A shared sentence signs one more field, so a private signature can never be read as shared.
const mac = (key: Buffer, c: SentenceClaim) =>
  createHmac("sha256", key)
    .update(JSON.stringify(c.shared ? [c.candidateId, c.seq, c.n, squashSentence(c.text), "shared"] : [c.candidateId, c.seq, c.n, squashSentence(c.text)]))
    .digest("base64url");

/** Null when no usable SESSION_SECRET is configured: the sentence is then spoken by the browser. */
export function signSentence(claim: SentenceClaim): string | null {
  const key = sentenceKey();
  return key ? mac(key, claim) : null;
}

/** The kind of sentence this server signed with these words in this place of this interview, or null if it signed none. */
export function readSentence(sig: string, claim: Omit<SentenceClaim, "shared">): SentenceKind | null {
  const key = sentenceKey();
  if (!key || typeof sig !== "string" || sig.length === 0) return null;
  const matches = (want: string) => sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want));
  if (matches(mac(key, claim))) return "private";
  if (matches(mac(key, { ...claim, shared: true }))) return "shared";
  return null;
}

export function verifySentence(sig: string, claim: Omit<SentenceClaim, "shared">): boolean {
  return readSentence(sig, claim) !== null;
}
