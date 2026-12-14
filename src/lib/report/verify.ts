import type { StoredEvidence } from "./schema";

/** Lowercases, unifies quote marks and collapses whitespace so cosmetic differences do not matter. */
export function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** A quote has to be long enough to carry meaning before it can support a score. */
export const MIN_QUOTE_CHARS = 20;
export const MIN_QUOTE_WORDS = 4;

/**
 * Checks a quote against the candidate's turns. A quote is verified only if it
 * appears verbatim (after normalisation) inside one candidate turn.
 */
export function verifyQuote(quote: string, candidateTurns: { seq: number; text: string }[]): StoredEvidence {
  const needle = normalizeForMatch(quote).replace(/^["'.\s…]+|["'.\s…]+$/g, "");
  // A fragment such as "yes" or "it was" appears in any transcript and proves nothing.
  if (needle.length >= MIN_QUOTE_CHARS && needle.split(" ").length >= MIN_QUOTE_WORDS) {
    for (const turn of candidateTurns) {
      if (normalizeForMatch(turn.text).includes(needle)) return { quote, verified: true, turnSeq: turn.seq };
    }
  }
  return { quote, verified: false, turnSeq: null };
}
