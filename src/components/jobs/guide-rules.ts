// Pure helpers for the guide editor: edit a round's questions and the rules keyed by their text.

import { plural } from "@/components/dashboard/words";
import { questionPlan, type QuestionRule, type Round } from "@/lib/guide/schema";

type Rules = NonNullable<Round["questionRules"]>;

/** Puts `rules` back on the round, or removes the key when nothing is left. */
function withRules(round: Round, rules: Rules): Round {
  const { questionRules: _old, ...rest } = round;
  return Object.keys(rules).length > 0 ? { ...rest, questionRules: rules } : rest;
}

export function setQuestionText(round: Round, index: number, text: string): Round {
  const old = round.questions[index];
  const questions = round.questions.map((q, i) => (i === index ? text : q));
  const next: Round = { ...round, questions };
  if (old === undefined || old === text || !round.questionRules) return next;
  const rule = round.questionRules[old];
  if (!rule) return next;
  const rules: Rules = { ...round.questionRules };
  if (!questions.includes(old)) delete rules[old];
  rules[text] = rule;
  return withRules(next, rules);
}

export function removeQuestion(round: Round, index: number): Round {
  const old = round.questions[index];
  const questions = round.questions.filter((_, i) => i !== index);
  const next: Round = { ...round, questions };
  if (old === undefined || !round.questionRules || questions.includes(old)) return next;
  const rules: Rules = { ...round.questionRules };
  delete rules[old];
  return withRules(next, rules);
}

export function addQuestion(round: Round): Round {
  return { ...round, questions: [...round.questions, "New question?"] };
}

/** The rule as the interview engine reads it, with defaults applied: no rule means core and must-ask. */
export function ruleOf(round: Round, index: number): { core: boolean; mustAsk: boolean; budgetSeconds: number } {
  const planned = questionPlan(round)[index];
  return planned ? { core: planned.core, mustAsk: planned.mustAsk, budgetSeconds: planned.budgetSeconds } : { core: true, mustAsk: true, budgetSeconds: 0 };
}

/** Changes one question's rule. `budgetSeconds: null` clears it. Setting core also sets must-ask to the same value. */
export function setQuestionRule(round: Round, index: number, patch: { core?: boolean; mustAsk?: boolean; budgetSeconds?: number | null }): Round {
  const text = round.questions[index];
  if (text === undefined) return round;
  const next: QuestionRule = { ...round.questionRules?.[text] };
  if (patch.core !== undefined) {
    next.core = patch.core;
    next.mustAsk = patch.core;
  }
  if (patch.mustAsk !== undefined && (patch.core ?? ruleOf(round, index).core)) next.mustAsk = patch.mustAsk;
  if (patch.budgetSeconds === null) delete next.budgetSeconds;
  else if (patch.budgetSeconds !== undefined) next.budgetSeconds = patch.budgetSeconds;
  return withRules(round, { ...round.questionRules, [text]: next });
}

/** Minutes the rounds run past the interview length, or null when they fit. */
export const minutesOver = (planned: number, length: number): number | null => (planned > length ? planned - length : null);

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
    if (!m) {
      general.push(issue);
      continue;
    }
    const n = Number(m[1]);
    const list = byRound.get(n);
    if (list) list.push(issue);
    else byRound.set(n, [issue]);
  }
  return { byRound, general };
}
