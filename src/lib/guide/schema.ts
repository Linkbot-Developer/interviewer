import { z } from "zod";

export const ROUND_TYPES = [
  "intro",
  "behavioral",
  "technical",
  "situational",
  "candidate_questions",
  "wrap_up",
] as const;
export type RoundType = (typeof ROUND_TYPES)[number];

export const ROUND_LABELS: Record<RoundType, string> = {
  intro: "Intro / screening",
  behavioral: "Behavioral (STAR)",
  technical: "Role-specific technical",
  situational: "Situational / case",
  candidate_questions: "Candidate questions",
  wrap_up: "Wrap-up",
};

/** Rounds that never carry scored competencies. */
export const UNSCORED_ROUNDS: RoundType[] = ["candidate_questions", "wrap_up"];

const id = z.string().regex(/^[a-z0-9_]{1,40}$/, "lowercase letters, digits and underscores only");

export const competencySchema = z.object({
  id,
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().min(5).max(300),
  weight: z.number().int().min(1).max(5),
  /** Anchors for scores 1, 3 and 5 on the 1-5 scale. */
  rubric: z.object({
    low: z.string().trim().min(5).max(300),
    mid: z.string().trim().min(5).max(300),
    high: z.string().trim().min(5).max(300),
  }),
});

/**
 * How one question is asked. Every key is optional and nothing is filled in when a guide is parsed, so a guide saved
 * before these keys existed (or by an editor that drops them) reads back unchanged. The defaults live in
 * questionPlan(): a question with no rule is core and must-ask.
 */
export const questionRuleSchema = z.object({
  /** Asked word for word and in order. A question that is not core is optional: asked as written only if time allows. */
  core: z.boolean().optional(),
  /** Asked even when the round's time is up. Only meaningful on a core question. */
  mustAsk: z.boolean().optional(),
  /** Time planned for the question and its probes. Defaults to the round's time divided by its questions. */
  budgetSeconds: z.number().int().min(10).max(900).optional(),
});
export type QuestionRule = z.infer<typeof questionRuleSchema>;

export const MAX_CORE_QUESTIONS_PER_ROUND = 5;
export const DEFAULT_MAX_PROBES = 1;

export const roundSchema = z.object({
  id,
  type: z.enum(ROUND_TYPES),
  title: z.string().trim().min(2).max(80),
  goal: z.string().trim().min(5).max(400),
  minutes: z.number().int().min(1).max(45),
  questions: z.array(z.string().trim().min(5).max(400)).min(3).max(6),
  /** Rules by exact question text, so they survive reordering and deleting questions. Rules for a text that is gone are ignored. */
  questionRules: z.record(z.string().max(400), questionRuleSchema).optional(),
  /** Follow-up questions allowed after each core question. Default 1. */
  maxProbesPerQuestion: z.number().int().min(0).max(2).optional(),
  competencies: z.array(competencySchema).max(4),
});

export const guideSchema = z
  .object({ rounds: z.array(roundSchema).min(3).max(8) })
  .superRefine((guide, ctx) => {
    const roundIds = new Set<string>();
    const competencyIds = new Set<string>();
    let scored = 0;
    guide.rounds.forEach((round, r) => {
      if (roundIds.has(round.id)) {
        ctx.addIssue({ code: "custom", path: ["rounds", r, "id"], message: `Duplicate round id "${round.id}"` });
      }
      roundIds.add(round.id);
      if (UNSCORED_ROUNDS.includes(round.type) && round.competencies.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["rounds", r, "competencies"],
          message: `${ROUND_LABELS[round.type]} rounds are not scored and cannot have competencies`,
        });
      }
      round.competencies.forEach((c, i) => {
        if (competencyIds.has(c.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["rounds", r, "competencies", i, "id"],
            message: `Duplicate competency id "${c.id}"`,
          });
        }
        competencyIds.add(c.id);
        scored += 1;
      });
    });
    if (scored === 0) {
      ctx.addIssue({ code: "custom", path: ["rounds"], message: "At least one round must score a competency" });
    }
    const last = guide.rounds[guide.rounds.length - 1];
    if (last && last.type !== "wrap_up") {
      ctx.addIssue({ code: "custom", path: ["rounds"], message: "The last round must be the wrap-up" });
    }
  });

export type Guide = z.infer<typeof guideSchema>;
export type Round = z.infer<typeof roundSchema>;
export type Competency = z.infer<typeof competencySchema>;

export type PlannedQuestion = { text: string; core: boolean; mustAsk: boolean; budgetSeconds: number };

/** Rounds whose questions are planned: the ones that score competencies. The others stay free-form. */
export const isPlannedRound = (round: Pick<Round, "type">) => !UNSCORED_ROUNDS.includes(round.type);
export const maxProbes = (round: Pick<Round, "maxProbesPerQuestion">) => round.maxProbesPerQuestion ?? DEFAULT_MAX_PROBES;

/** The round's questions with defaults applied on read: no rule means core and must-ask. */
export function questionPlan(round: Pick<Round, "questions" | "minutes" | "questionRules">): PlannedQuestion[] {
  const fallbackBudget = Math.max(10, Math.floor((round.minutes * 60) / Math.max(1, round.questions.length)));
  return round.questions.map((text) => {
    const rule = round.questionRules?.[text];
    const core = rule?.core ?? true;
    return { text, core, mustAsk: core && (rule?.mustAsk ?? true), budgetSeconds: rule?.budgetSeconds ?? fallbackBudget };
  });
}

export const totalMinutes = (guide: Guide) => guide.rounds.reduce((sum, r) => sum + r.minutes, 0);

const FIELD_NAMES: Record<string, string> = { title: "title", goal: "goal", minutes: "minutes", name: "name", description: "description", weight: "weight", low: "“score 1” description", mid: "“score 3” description", high: "“score 5” description" };

/** ["rounds", 0, "questions", 2] -> "Round 1, question 3". */
function describePath(path: PropertyKey[]): string {
  const parts: string[] = [];
  for (let k = 0; k < path.length; k++) {
    const key = path[k];
    const next = path[k + 1];
    if (key === "rounds" && typeof next === "number") parts.push(`Round ${next + 1}`), k++;
    else if (key === "questions" && typeof next === "number") parts.push(`question ${next + 1}`), k++;
    else if (key === "competencies" && typeof next === "number") parts.push(`competency ${next + 1}`), k++;
    else if (key === "questions") parts.push("questions");
    else if (key === "competencies") parts.push("competencies");
    else if (key === "rounds") parts.push("rounds");
    else if (key === "rubric") continue;
    else if (typeof key === "string") parts.push(FIELD_NAMES[key] ?? key);
  }
  return parts.join(", ") || "Guide";
}

/** Turns the validator's wording into something a recruiter can act on. */
function plainMessage(message: string, standalone = false): string {
  const size = /expected (string|array) to have ([<>]=?)(\d+) (characters|items)/.exec(message);
  if (size) {
    const [, kind, op, n, unit] = size;
    const what = kind === "string" ? unit : "entries";
    return op?.startsWith(">") ? `needs at least ${n} ${what}` : `can have at most ${n} ${what}`;
  }
  return standalone ? message : message.charAt(0).toLowerCase() + message.slice(1);
}

/** Problems that block publishing, as readable sentences. */
export function guideIssues(input: unknown, lengthMinutes: number): string[] {
  const parsed = guideSchema.safeParse(input);
  if (!parsed.success) {
    return [...new Set(parsed.error.issues.map((i) => (i.path.length > 1 ? `${describePath(i.path)}: ${plainMessage(i.message)}` : plainMessage(i.message, true))))];
  }
  const total = totalMinutes(parsed.data);
  const issues = total > lengthMinutes ? [`Round time budgets add up to ${total} min, which is over the ${lengthMinutes} min interview length`] : [];
  parsed.data.rounds.forEach((round, r) => {
    if (!isPlannedRound(round)) return;
    const plan = questionPlan(round);
    const n = r + 1;
    const roundSeconds = round.minutes * 60;
    plan.forEach((q, k) => {
      if (!q.core && round.questionRules?.[q.text]?.mustAsk) issues.push(`Round ${n}, question ${k + 1}: only a core question can be must-ask`);
    });
    const core = plan.filter((q) => q.core);
    if (core.length > MAX_CORE_QUESTIONS_PER_ROUND) issues.push(`Round ${n}: ${core.length} core questions; at most ${MAX_CORE_QUESTIONS_PER_ROUND} are allowed`);
    const mustSeconds = plan.filter((q) => q.mustAsk).reduce((sum, q) => sum + q.budgetSeconds, 0);
    const coreSeconds = core.reduce((sum, q) => sum + q.budgetSeconds, 0);
    if (mustSeconds > roundSeconds) issues.push(`Round ${n}: the must-ask questions need ${mustSeconds} s but the round only has ${round.minutes} min`);
    else if (coreSeconds > roundSeconds) issues.push(`Round ${n}: the question time budgets add up to ${coreSeconds} s, more than the round's ${round.minutes} min`);
  });
  return issues;
}

export const allCompetencies = (guide: Guide) =>
  guide.rounds.flatMap((round) => round.competencies.map((c) => ({ ...c, roundId: round.id, roundTitle: round.title })));

/** What the model is asked for: no ids and no hard limits, both are applied in code afterwards. */
export const guideDraftSchema = z.object({
  rounds: z.array(
    z.object({
      type: z.enum(ROUND_TYPES),
      title: z.string(),
      goal: z.string(),
      minutes: z.number(),
      questions: z.array(z.string()),
      competencies: z.array(
        z.object({
          name: z.string(),
          description: z.string(),
          weight: z.number(),
          rubric: z.object({ low: z.string(), mid: z.string(), high: z.string() }),
        }),
      ),
    }),
  ),
});
export type GuideDraft = z.infer<typeof guideDraftSchema>;
