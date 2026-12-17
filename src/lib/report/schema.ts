import { z } from "zod";
import type { Guide } from "@/lib/guide/schema";
import { allCompetencies } from "@/lib/guide/schema";

export const REPORT_HEADER = "Decision support for a human reviewer, not a hiring decision.";

export const competencyScoreSchema = z
  .object({
    competencyId: z.string().min(1),
    /** 1-5 against the rubric, or null when the transcript holds too little evidence. */
    score: z.number().int().min(1).max(5).nullable(),
    rationale: z.string().trim().min(5).max(900),
    /** Verbatim quotes from the candidate's own words. */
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

/** Plain shape requested from the model; limits are enforced by reportSchema afterwards. */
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

export const BANDS = ["strong", "solid", "mixed", "limited", "insufficient"] as const;
export type Band = (typeof BANDS)[number];

/** The band as the AI's fit for the role: a reading of the rubric scores, never a decision. */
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
  /** Only available for spoken answers with a measured duration. */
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
  /** Share of total competency weight that received a score, 0-1. */
  coverage: number;
  delivery: DeliveryMetrics;
  heuristic: boolean;
};

/**
 * The recommendation band is arithmetic over the per-competency scores and the
 * guide's weights. Delivery metrics and integrity signals are not inputs.
 */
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
