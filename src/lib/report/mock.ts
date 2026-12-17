// Heuristic report for demo mode, when no text model is configured: scores come from answer length and concrete detail.
import type { Guide } from "@/lib/guide/schema";
import { wordCount } from "@/lib/interview/read-answer";
import type { Report } from "./schema";

function pickQuotes(texts: string[]): string[] {
  return texts
    .flatMap((t) => t.match(/[^.!?\n]+[.!?]?/g) ?? [])
    .map((s) => s.trim())
    .filter((s) => wordCount(s) >= 5 && s.length <= 280)
    .sort((a, b) => Number(/\d/.test(b)) - Number(/\d/.test(a)) || b.length - a.length)
    .slice(0, 2);
}

function heuristicScore(total: number, specifics: number, outcome: boolean): number {
  let score = 1;
  if (total >= 30) score = 2;
  if (total >= 80) score = 3;
  if (specifics >= 2) score += 1;
  if (outcome && total >= 30) score += 1;
  return Math.min(5, score);
}

export function heuristicReport(guide: Guide, candidateTurns: { roundId: string; text: string }[]): Report {
  const competencies: Report["competencies"] = [];
  const strengths: string[] = [];
  const gaps: string[] = [];

  for (const round of guide.rounds) {
    const texts = candidateTurns.filter((t) => t.roundId === round.id || t.roundId === "meeting").map((t) => t.text);
    const joined = texts.join(" ");
    const total = wordCount(joined);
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
      const score = heuristicScore(total, specifics, outcome);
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
