// Sentence signatures: the server's statement that it streamed exactly this sentence, as sentence n of interviewer turn seq, to this candidate. /api/tts speaks only signed sentences.
import { purposeKey, safeEqual, sign } from "@/lib/session-token";

const PURPOSE = "interviewer/tts-sentence/v1";

type SentenceClaim = {
  candidateId: string;
  seq: number;
  n: number;
  text: string;
  /** Words every candidate of the job hears verbatim, whose audio may be reused. */
  shared?: boolean;
};

export const squashSentence = (s: string) => s.replace(/\s+/g, " ").trim();

const mac = (key: Buffer, c: SentenceClaim) => sign(JSON.stringify([c.candidateId, c.seq, c.n, squashSentence(c.text), ...(c.shared ? ["shared"] : [])]), key);

/** Signs the sentence, or returns null when no usable SESSION_SECRET is configured. */
export function signSentence(claim: SentenceClaim): string | null {
  const key = purposeKey(PURPOSE);
  return key ? mac(key, claim) : null;
}

/** The kind of sentence this server signed with these words in this place of this interview, or null if it signed none. */
export function readSentence(sig: string, claim: Omit<SentenceClaim, "shared">): "private" | "shared" | null {
  const key = purposeKey(PURPOSE);
  if (!key || typeof sig !== "string" || sig.length === 0) return null;
  if (safeEqual(sig, mac(key, claim))) return "private";
  if (safeEqual(sig, mac(key, { ...claim, shared: true }))) return "shared";
  return null;
}

export function verifySentence(sig: string, claim: Omit<SentenceClaim, "shared">): boolean {
  return readSentence(sig, claim) !== null;
}
