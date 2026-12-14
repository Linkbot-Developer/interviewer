import type { Guide } from "@/lib/guide/schema";
import type { Report } from "./schema";

// Heuristic scoring for demo mode (no text model). It looks at transcript
// content only: how much was said and whether it contains concrete detail.
// It is a placeholder so the flow can be tested, not an assessment.

const countWords = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

function pickQuotes(texts: string[]): string[] {
  const sentences = texts
    .flatMap((t) => t.match(/[^.!?\n]+[.!?]?/g) ?? [])
    .map((s) => s.trim())
    .filter((s) => countWords(s) >= 5 && s.length <= 280);
  const ranked = [...sentences].sort((a, b) => Number(/\d/.test(b)) - Number(/\d/.test(a)) || b.length - a.length);
  return ranked.slice(0, 2);
}

export function heuristicReport(guide: Guide, candidateTurns: { roundId: string; text: string }[]): Report {
  const competencies: Report["competencies"] = [];
  const strengths: string[] = [];
  const gaps: string[] = [];

  for (const round of guide.rounds) {
    // Imported meeting transcripts have no rounds (roundId "meeting"): every answer counts for every round.
    const texts = candidateTurns.filter((t) => t.roundId === round.id || t.roundId === "meeting").map((t) => t.text);
    const joined = texts.join(" ");
    const total = countWords(joined);
    const specifics = (joined.match(/\b\d+(\.\d+)?%?/g)?.length ?? 0) + (joined.match(/\b(I|we) (built|led|wrote|designed|fixed|shipped|measured|reduced|increased|migrated|tested)\b/gi)?.length ?? 0);
    const outcome = /\b(result|outcome|as a result|which meant|so that|improved|reduced|increased|saved|shipped|delivered)\b/i.test(joined);
    const quotes = pickQuotes(texts);

    for (const c of round.competencies) {
      if (total < 8 || quotes.length === 0) {
        competencies.push({
          competencyId: c.id,
          score: null,
          rationale: `Demo heuristic: the candidate said too little in "${round.title}" to score this.`,
          evidence: [],
        });
        gaps.push(`${c.name}: not enough was said to assess.`);
        continue;
      }
      let score = 1;
      if (total >= 30) score = 2;
      if (total >= 80) score = 3;
      if (specifics >= 2) score += 1;
      if (outcome && total >= 30) score += 1;
      score = Math.min(5, score);
      competencies.push({
        competencyId: c.id,
        score,
        rationale: `Demo heuristic: ${total} words in "${round.title}", ${specifics} concrete detail${specifics === 1 ? "" : "s"}, ${outcome ? "an outcome was described" : "no outcome described"}. This is not a model-based assessment.`,
        evidence: quotes.map((quote) => ({ quote })),
      });
      if (score >= 4) strengths.push(`${c.name}: detailed, concrete answers.`);
      if (score <= 2) gaps.push(`${c.name}: answers were short or lacked concrete detail.`);
    }
  }

  return {
    summary:
      "Demo mode summary. No AI model is configured, so scores come from a simple heuristic over answer length and concrete detail. Read the transcript before relying on anything here.",
    competencies,
    strengths: strengths.slice(0, 6),
    gaps: gaps.slice(0, 6),
  };
}
