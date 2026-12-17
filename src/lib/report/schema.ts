import { z } from "zod";
import { allCompetencies, type Guide } from "@/lib/guide/schema";

export const REPORT_HEADER = "Decision support for a human reviewer, not a hiring decision.";

const competencyScoreSchema = z
  .object({
    competencyId: z.string().min(1),
    score: z.number().int().min(1).max(5).nullable(),
    rationale: z.string().trim().min(5).max(900),
    evidence: z.array(z.object({ quote: z.string().trim().min(3).max(600) })).max(2),
  })
  .refine((c) => c.score === null || c.evidence.length >= 1, {
    message: "A score needs at least one transcript quote as evidence",
    path: ["evidence"],
  });

export const reportSchema = z.object({
  summary: z.string().trim().min(10).max(1200),
  competencies: z.array(competencyScoreSchema).min(1),
  strengths: z.array(z.string().trim().min(3).max(300)).max(6),
  gaps: z.array(z.string().trim().min(3).max(300)).max(6),
});
export type Report = z.infer<typeof reportSchema>;

export const reportDraftSchema = z.object({
  summary: z.string(),
  competencies: z.array(
    z.object({
      competencyId: z.string(),
      score: z.number().nullable(),
      rationale: z.string(),
      evidence: z.array(z.object({ quote: z.string() })),
    }),
  ),
  strengths: z.array(z.string()),
  gaps: z.array(z.string()),
});
export type ReportDraft = z.infer<typeof reportDraftSchema>;

const BANDS = ["strong", "solid", "mixed", "limited", "insufficient"] as const;
export type Band = (typeof BANDS)[number];

export const BAND_LABELS: Record<Band, { label: string; hint: string }> = {
  strong: { label: "Strong fit", hint: "Answers met the top of the rubric on most weighted competencies." },
  solid: { label: "Good fit", hint: "Answers met the rubric on most weighted competencies." },
  mixed: { label: "Possible fit", hint: "Some competencies were evidenced well, others thinly." },
  limited: { label: "Weak fit", hint: "Answers gave little evidence against the rubric." },
  insufficient: { label: "Not enough evidence", hint: "Too little of the interview was completed to judge fit." },
};

export type DeliveryMetrics = {
  answers: number;
  words: number;
  avgWordsPerAnswer: number;
  fillerPer100Words: number;
  wordsPerMinute: number | null;
};

export type StoredEvidence = { quote: string; verified: boolean; turnSeq: number | null };
export type StoredReport = {
  summary: string;
  competencies: { competencyId: string; score: number | null; rationale: string; evidence: StoredEvidence[] }[];
  strengths: string[];
  gaps: string[];
  band: Band;
  weightedScore: number | null;
  coverage: number;
  delivery: DeliveryMetrics;
  heuristic: boolean;
};

/** Weights the competency scores by the guide: the share of weight scored, the weighted mean, and the band it falls in. */
export function computeBand(scores: { competencyId: string; score: number | null }[], guide: Guide) {
  const weights = new Map(allCompetencies(guide).map((c) => [c.id, c.weight]));
  let total = 0;
  let scoredWeight = 0;
  let weighted = 0;
  for (const [id, weight] of weights) {
    total += weight;
    const score = scores.find((s) => s.competencyId === id)?.score ?? null;
    if (score !== null) {
      scoredWeight += weight;
      weighted += weight * score;
    }
  }
  const coverage = total > 0 ? scoredWeight / total : 0;
  if (scoredWeight === 0 || coverage < 0.5) return { band: "insufficient" as Band, weightedScore: null, coverage };
  const weightedScore = Math.round((weighted / scoredWeight) * 100) / 100;
  const band: Band = weightedScore >= 4.2 ? "strong" : weightedScore >= 3.4 ? "solid" : weightedScore >= 2.5 ? "mixed" : "limited";
  return { band, weightedScore, coverage };
}
