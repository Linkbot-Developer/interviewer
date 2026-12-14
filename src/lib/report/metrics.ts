import type { DeliveryMetrics } from "./schema";

const FILLERS = /\b(um+|uh+|er+m?|you know|sort of|kind of|basically|literally|i mean)\b/gi;
const countWords = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** Coaching-only numbers. They are shown separately and never feed the recommendation band. */
export function deliveryMetrics(candidateTurns: { text: string; durationMs: number | null }[]): DeliveryMetrics {
  const words = candidateTurns.reduce((n, t) => n + countWords(t.text), 0);
  const fillers = candidateTurns.reduce((n, t) => n + (t.text.match(FILLERS)?.length ?? 0), 0);
  const timed = candidateTurns.filter((t) => t.durationMs && t.durationMs > 2000);
  const timedWords = timed.reduce((n, t) => n + countWords(t.text), 0);
  const timedMs = timed.reduce((n, t) => n + (t.durationMs ?? 0), 0);
  return {
    answers: candidateTurns.length,
    words,
    avgWordsPerAnswer: candidateTurns.length ? Math.round(words / candidateTurns.length) : 0,
    fillerPer100Words: words ? Math.round((fillers / words) * 1000) / 10 : 0,
    wordsPerMinute: timedMs > 0 ? Math.round(timedWords / (timedMs / 60000)) : null,
  };
}
