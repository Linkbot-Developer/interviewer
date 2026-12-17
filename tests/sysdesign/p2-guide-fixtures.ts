import { templateGuide } from "@/lib/guide/mock";
import type { Guide } from "@/lib/guide/schema";
import { planStep } from "@/lib/interview/plan";
import { applyAction, decideDirective, initialState, type InterviewState } from "@/lib/interview/state";

export const MIN = 60_000;
export const LONG_ANSWER = "I worked with the team on the migration, we agreed an approach together, split the work between us and reviewed each other's changes before every release over several weeks";
export const description = "We build a design system in React and TypeScript. The team is fully remote across Europe.";
export const job = { title: "Senior Frontend Engineer", description, seniority: "Senior", lengthMinutes: 45 };
export const fresh = (): Guide => structuredClone(templateGuide(job));
export const BEHAVIORAL = 1;

/** The guide as it was stored before question rules existed: no questionRules or maxProbesPerQuestion anywhere. */
export function oldGuide(): Guide {
  const g = fresh() as unknown as { rounds: Record<string, unknown>[] };
  for (const r of g.rounds) {
    delete r.questionRules;
    delete r.maxProbesPerQuestion;
  }
  return g as unknown as Guide;
}

/** Sets the rules for one round by question position. */
export function withRules(guide: Guide, round: number, rules: ({ core?: boolean; mustAsk?: boolean; budgetSeconds?: number } | undefined)[], maxProbes?: number): Guide {
  const g = structuredClone(guide);
  const r = g.rounds[round]!;
  r.questionRules = Object.fromEntries(rules.flatMap((rule, i) => (rule ? [[r.questions[i]!, rule]] : [])));
  if (maxProbes !== undefined) r.maxProbesPerQuestion = maxProbes;
  return g;
}

/** One interviewer turn the way runTurn takes it: directive, then the step, then the state change. */
export function turn(guide: Guide, state: InterviewState, activeMs: number, answer: string, opts: { length?: number; timeScale?: number } = {}) {
  const length = opts.length ?? job.lengthMinutes;
  const directive = decideDirective(state, guide, activeMs, length, opts.timeScale ?? 1, answer);
  const step = planStep({ state, guide, directive, lastAnswer: answer, activeMs, lengthMinutes: length, timeScale: opts.timeScale ?? 1 });
  const next = applyAction(state, directive, "stay", activeMs, { guide, step });
  return { directive, step, next: next.state, applied: next.applied };
}

export const inRound = (index: number, extra: Partial<InterviewState> = {}): InterviewState => ({ ...initialState(), roundIndex: index, askedInRound: 1, seedIndex: 1, ...extra });
