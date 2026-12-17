import type { StoredEvidence } from "./schema";

/** Lowercases, unifies quote marks and dashes, and collapses whitespace. */
function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

const MIN_QUOTE_CHARS = 20;
const MIN_QUOTE_WORDS = 4;

/** Verifies a quote that is long enough and appears verbatim, after normalisation, inside one candidate turn. */
export function verifyQuote(quote: string, candidateTurns: { seq: number; text: string }[]): StoredEvidence {
  const needle = normalizeForMatch(quote).replace(/^["'.\s…]+|["'.\s…]+$/g, "");
  if (needle.length >= MIN_QUOTE_CHARS && needle.split(" ").length >= MIN_QUOTE_WORDS) {
    for (const turn of candidateTurns) {
      if (normalizeForMatch(turn.text).includes(needle)) return { quote, verified: true, turnSeq: turn.seq };
    }
  }
  return { quote, verified: false, turnSeq: null };
}
