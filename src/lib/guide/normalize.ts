import { slugify } from "@/lib/ids";
import { DEFAULT_MAX_PROBES, ROUND_TYPES, evenBudgetSeconds, guideSchema, isPlannedRound, type Guide, type GuideDraft } from "./schema";

/** Splits `total` minutes across weights, at least 1 each, using largest remainders. */
export function allocateMinutes(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (n === 0) return [];
  const spare = Math.max(0, total - n);
  const sum = weights.reduce((a, b) => a + Math.max(0, b), 0) || n;
  const exact = weights.map((w) => (Math.max(0, w) / sum) * spare);
  const out = exact.map((x) => 1 + Math.floor(x));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k]![1]]! += 1;
  return out;
}

const clampInt = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number.isFinite(n) ? n : lo)));
const cut = (s: string, max: number) => s.trim().slice(0, max);

/** Returns `base`, or `base` with a numeric suffix if it is already in `used`, and records the result. */
function uniqueId(base: string, used: Set<string>): string {
  let candidate = base;
  for (let i = 2; used.has(candidate); i++) candidate = `${base.slice(0, 36)}_${i}`;
  used.add(candidate);
  return candidate;
}

/**
 * Turns a model draft into a valid guide: ordered rounds, generated ids,
 * time budgets rescaled to the interview length, unscored rounds cleared.
 * Throws a ZodError if the draft still cannot satisfy the guide schema.
 */
export function normalizeGuide(draft: GuideDraft, lengthMinutes: number): Guide {
  const ordered = [...draft.rounds].sort((a, b) => ROUND_TYPES.indexOf(a.type) - ROUND_TYPES.indexOf(b.type)).slice(0, 8);
  const minutes = allocateMinutes(lengthMinutes, ordered.map((r) => r.minutes));
  const usedRounds = new Set<string>();
  const usedCompetencies = new Set<string>();

  return guideSchema.parse({
    rounds: ordered.map((round, i) => {
      const questions = round.questions.map((q) => cut(q, 400)).filter((q) => q.length >= 5).slice(0, 6);
      const planned = isPlannedRound(round);
      const budgetSeconds = evenBudgetSeconds(minutes[i] ?? 1, questions.length);
      return {
        id: uniqueId(slugify(round.type, "round"), usedRounds),
        type: round.type,
        title: cut(round.title, 80),
        goal: cut(round.goal, 400),
        minutes: minutes[i],
        questions,
        ...(planned
          ? {
              questionRules: Object.fromEntries(questions.map((q, k) => [q, { core: true, mustAsk: k === 0, budgetSeconds }])),
              maxProbesPerQuestion: DEFAULT_MAX_PROBES,
            }
          : {}),
        competencies: planned
          ? round.competencies.slice(0, 4).map((c) => ({
              id: uniqueId(slugify(c.name, "competency"), usedCompetencies),
              name: cut(c.name, 60),
              description: cut(c.description, 300),
              weight: clampInt(c.weight, 1, 5),
              rubric: { low: cut(c.rubric.low, 300), mid: cut(c.rubric.mid, 300), high: cut(c.rubric.high, 300) },
            }))
          : [],
      };
    }),
  });
}
