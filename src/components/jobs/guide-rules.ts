import { questionPlan, type QuestionRule, type Round } from "@/lib/guide/schema";

// Pure helpers for the guide editor. A round is always copied with a spread, so a field this editor does
// not know about (the guide schema strips unknown keys, but a newer guide may carry them) survives a save.
// Rules are keyed by the exact question text, so editing or deleting a question has to move or drop its key.

type Rules = NonNullable<Round["questionRules"]>;

/** Puts `rules` back on the round, or removes the key when nothing is left. */
function withRules(round: Round, rules: Rules): Round {
  const { questionRules: _old, ...rest } = round;
  return Object.keys(rules).length > 0 ? { ...rest, questionRules: rules } : rest;
}

const stillUsed = (questions: string[], text: string) => questions.includes(text);

export function setQuestionText(round: Round, index: number, text: string): Round {
  const old = round.questions[index];
  const questions = round.questions.map((q, i) => (i === index ? text : q));
  const next: Round = { ...round, questions };
  if (old === undefined || old === text || !round.questionRules) return next;
  const rule = round.questionRules[old];
  if (!rule) return next;
  const rules: Rules = { ...round.questionRules };
  // Another question with the same words keeps the old rule.
  if (!stillUsed(questions, old)) delete rules[old];
  rules[text] = rule;
  return withRules(next, rules);
}

export function removeQuestion(round: Round, index: number): Round {
  const old = round.questions[index];
  const questions = round.questions.filter((_, i) => i !== index);
  const next: Round = { ...round, questions };
  if (old === undefined || !round.questionRules || stillUsed(questions, old)) return next;
  const rules: Rules = { ...round.questionRules };
  delete rules[old];
  return withRules(next, rules);
}

export function addQuestion(round: Round, text = "New question?"): Round {
  return { ...round, questions: [...round.questions, text] };
}

/** The rule as the interview engine reads it: defaults applied (no rule means core, must-ask). */
export function ruleOf(round: Round, index: number): { core: boolean; mustAsk: boolean; budgetSeconds: number } {
  const planned = questionPlan(round)[index];
  return planned ? { core: planned.core, mustAsk: planned.mustAsk, budgetSeconds: planned.budgetSeconds } : { core: true, mustAsk: true, budgetSeconds: 0 };
}

/**
 * Changes one question's rule. `budgetSeconds: null` clears it. Unticking core also stores must-ask as
 * false (the server flags must-ask on an optional question); ticking core again restores must-ask.
 */
export function setQuestionRule(round: Round, index: number, patch: { core?: boolean; mustAsk?: boolean; budgetSeconds?: number | null }): Round {
  const text = round.questions[index];
  if (text === undefined) return round;
  const current: QuestionRule = { ...round.questionRules?.[text] };
  const next: QuestionRule = { ...current };
  if (patch.core !== undefined) {
    next.core = patch.core;
    next.mustAsk = patch.core;
  }
  if (patch.mustAsk !== undefined && (patch.core ?? ruleOf(round, index).core)) next.mustAsk = patch.mustAsk;
  if (patch.budgetSeconds !== undefined) {
    if (patch.budgetSeconds === null) delete next.budgetSeconds;
    else next.budgetSeconds = patch.budgetSeconds;
  }
  return withRules(round, { ...round.questionRules, [text]: next });
}

/** Minutes the rounds run past the interview length, or null when they fit. */
export const minutesOver = (planned: number, length: number): number | null => (planned > length ? planned - length : null);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "10 min · 3 questions · 1 competency": the line under a collapsed round's title. */
export function roundSummary(round: Pick<Round, "minutes" | "questions" | "competencies">): string {
  const comps = round.competencies.length === 0 ? "no competencies" : plural(round.competencies.length, "competency", "competencies");
  return `${Number(round.minutes) || 0} min · ${plural(round.questions.length, "question")} · ${comps}`;
}

/** Splits guideIssues() sentences into those that name a round ("Round 2 ...") and the rest. */
export function issuesByRound(issues: string[]): { byRound: Map<number, string[]>; general: string[] } {
  const byRound = new Map<number, string[]>();
  const general: string[] = [];
  for (const issue of issues) {
    const m = /^Round (\d+)\b/.exec(issue);
    if (m) {
      const n = Number(m[1]);
      byRound.set(n, [...(byRound.get(n) ?? []), issue]);
    } else general.push(issue);
  }
  return { byRound, general };
}
