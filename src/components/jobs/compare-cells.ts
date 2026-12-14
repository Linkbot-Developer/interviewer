import type { StatusKey } from "@/components/ui/status-chip";
import type { StoredEvidence } from "@/lib/report/schema";

/** The values a recruiter can have recorded on an application. "proceed" is shown as "Advanced". Every decision label goes through decisionKey. */
export type RecordedDecision = "shortlist" | "hold" | "reject" | "proceed";

/** The chip for a decision, or "no decision yet". The switch is exhaustive: a new value fails the type check here. */
export function decisionKey(d: RecordedDecision | null): StatusKey {
  switch (d) {
    case null:
      return "no_decision";
    case "shortlist":
      return "shortlist";
    case "hold":
      return "hold";
    case "reject":
      return "reject";
    case "proceed":
      return "advanced";
    default: {
      const never: never = d;
      return never;
    }
  }
}

/** Quotes the scorecard cites for one competency, split by whether they were found word for word in the transcript. */
export function quoteCounts(evidence: StoredEvidence[]): { verified: number; unverified: number } {
  const verified = evidence.filter((e) => e.verified).length;
  return { verified, unverified: evidence.length - verified };
}

const quotes = (n: number) => `${n} ${n === 1 ? "quote" : "quotes"}`;

/** "2 quotes", "No quotes", "1 quote, not found word for word": an unverified quote never counts as evidence. */
export function quoteLabel({ verified, unverified }: { verified: number; unverified: number }): string {
  if (verified === 0 && unverified === 0) return "No quotes";
  if (verified === 0) return `${quotes(unverified)}, not found word for word`;
  return unverified > 0 ? `${quotes(verified)}, ${unverified} not found word for word` : quotes(verified);
}
