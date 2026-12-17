import { wordCount } from "@/lib/interview/read-answer";
import type { DeliveryMetrics } from "./schema";

const FILLERS = /\b(um+|uh+|er+m?|you know|sort of|kind of|basically|literally|i mean)\b/gi;

/** Answer count, length, filler rate and speaking pace over the candidate's turns. */
export function deliveryMetrics(candidateTurns: { text: string; durationMs: number | null }[]): DeliveryMetrics {
  const words = candidateTurns.reduce((n, t) => n + wordCount(t.text), 0);
  const fillers = candidateTurns.reduce((n, t) => n + (t.text.match(FILLERS)?.length ?? 0), 0);
  const timed = candidateTurns.filter((t) => t.durationMs && t.durationMs > 2000);
  const timedWords = timed.reduce((n, t) => n + wordCount(t.text), 0);
  const timedMs = timed.reduce((n, t) => n + (t.durationMs ?? 0), 0);
  return {
    answers: candidateTurns.length,
    words,
    avgWordsPerAnswer: candidateTurns.length ? Math.round(words / candidateTurns.length) : 0,
    fillerPer100Words: words ? Math.round((fillers / words) * 1000) / 10 : 0,
    wordsPerMinute: timedMs > 0 ? Math.round(timedWords / (timedMs / 60000)) : null,
  };
}
