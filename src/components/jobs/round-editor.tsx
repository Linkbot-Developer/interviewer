"use client";

import { Button } from "@/components/ui/button";
import { Field, Help } from "@/components/ui/field";
import { Note } from "@/components/ui/note";
import { Disclosure } from "@/components/ui/sheet";
import { ROUND_LABELS, ROUND_TYPES, UNSCORED_ROUNDS, type Competency, type Round, type RoundType } from "@/lib/guide/schema";
import { addQuestion, removeQuestion, ruleOf, setQuestionRule, setQuestionText } from "./guide-rules";

const rid = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;

export const blankCompetency = (): Competency => ({
  id: rid("c"),
  name: "New competency",
  description: "What a good answer shows.",
  weight: 3,
  rubric: { low: "Describe an answer worth 1.", mid: "Describe an answer worth 3.", high: "Describe an answer worth 5." },
});

export const blankRound = (): Round => ({
  id: rid("r"),
  type: "situational",
  title: "New round",
  goal: "What this round should find out.",
  minutes: 3,
  questions: ["First question for this round?", "Second question for this round?", "Third question for this round?"],
  competencies: [],
});

export const MIN_QUESTIONS = 3;
export const MAX_QUESTIONS = 6;
export const MAX_COMPETENCIES = 4;

/** Called after a change that moves or removes something: where focus goes next, and what a screen reader hears. */
type Say = (message: string, focusId?: string) => void;

/**
 * The inside of one round: type, title, minutes, goal, questions (with the core, must-ask and time rules for the
 * rounds that are planned) and competencies. Every change builds a new round from the old one with a spread,
 * so a field this editor does not show (for example a rule for another question) is kept.
 */
export function RoundEditor({ round, index: i, issues, update, say }: { round: Round; index: number; issues: string[]; update: (next: Round) => void; say: Say }) {
  const scored = !UNSCORED_ROUNDS.includes(round.type);
  const n = i + 1;
  const patch = (p: Partial<Round>) => update({ ...round, ...p });
  const setCompetency = (j: number, p: Partial<Competency>) => patch({ competencies: round.competencies.map((c, k) => (k === j ? { ...c, ...p } : c)) });
  const atFloor = round.questions.length <= MIN_QUESTIONS;
  const atCeiling = round.questions.length >= MAX_QUESTIONS;

  return (
    <div className="space-y-6">
      {issues.length > 0 && (
        <Note tier="attention" title={`Round ${n} needs attention`}>
          <ul className="list-disc pl-5">
            {issues.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Note>
      )}

      <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
        <Field
          as="select"
          id={`r${i}-type`}
          label={`Type of round ${n}`}
          value={round.type}
          onChange={(e) => {
            const type = e.target.value as RoundType;
            patch({ type, competencies: UNSCORED_ROUNDS.includes(type) ? [] : round.competencies });
          }}
        >
          {ROUND_TYPES.map((t) => (
            <option key={t} value={t}>
              {ROUND_LABELS[t]}
            </option>
          ))}
        </Field>
        <Field
          id={`r${i}-min`}
          label="Minutes"
          type="number"
          inputMode="numeric"
          min={1}
          max={45}
          value={round.minutes || ""}
          onChange={(e) => patch({ minutes: e.target.value === "" ? 0 : Math.round(Number(e.target.value)) || 0 })}
        />
      </div>
      <Field id={`r${i}-title`} label="Title" value={round.title} maxLength={80} onChange={(e) => patch({ title: e.target.value })} />
      <Field as="textarea" id={`r${i}-goal`} label="Goal" rows={2} value={round.goal} maxLength={400} onChange={(e) => patch({ goal: e.target.value })} />

      <fieldset className="min-w-0">
        <legend className="ui-label">
          {scored ? "Questions (asked as written)" : "Starting questions"}
          <span className="ui-label-mark">
            {" "}
            ({round.questions.length} now; {MIN_QUESTIONS} to {MAX_QUESTIONS} allowed)
          </span>
        </legend>
        <ul className="space-y-4">
          {round.questions.map((q, k) => {
            const rule = ruleOf(round, k);
            const explicitBudget = round.questionRules?.[q]?.budgetSeconds;
            return (
              <li key={k} className="space-y-2">
                <div className="flex items-start gap-2">
                  <textarea
                    id={`r${i}-q${k}`}
                    aria-label={`Question ${k + 1}, round ${n}`}
                    className="ui-field min-w-0 flex-1"
                    rows={2}
                    value={q}
                    maxLength={400}
                    onChange={(e) => update(setQuestionText(round, k, e.target.value))}
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={atFloor}
                    describedBy={atFloor ? `r${i}-q-floor` : undefined}
                    aria-label={`Remove question ${k + 1}, round ${n}`}
                    onClick={() => {
                      update(removeQuestion(round, k));
                      const left = round.questions.length - 1;
                      say(`Question ${k + 1} removed from round ${n}. ${left} questions left.`, `r${i}-q${Math.max(0, k - 1)}`);
                    }}
                  >
                    Remove
                  </Button>
                </div>
                {scored && (
                  <Disclosure
                    summary={<span className="text-caption">Question {k + 1} rules</span>}
                    meta={`${rule.core ? "Core" : "Optional"}${rule.mustAsk ? " · must-ask" : ""} · ${rule.budgetSeconds} s`}
                  >
                  <div className="flex flex-wrap items-end gap-x-6 gap-y-2 pt-2">
                    <label className="text-caption flex min-h-6 items-center gap-2">
                      <input type="checkbox" className="size-4" checked={rule.core} onChange={(e) => update(setQuestionRule(round, k, { core: e.target.checked }))} />
                      <span>
                        Core<span className="sr-only"> question {k + 1}</span> (asked word for word)
                      </span>
                    </label>
                    <label className={rule.core ? "text-caption flex min-h-6 items-center gap-2" : "text-caption flex min-h-6 items-center gap-2 text-ink-3"}>
                      <input type="checkbox" className="size-4" checked={rule.mustAsk} disabled={!rule.core} onChange={(e) => update(setQuestionRule(round, k, { mustAsk: e.target.checked }))} />
                      <span>
                        Must-ask<span className="sr-only"> question {k + 1}</span>
                        {!rule.core && <span className="text-caption"> (only a core question can be must-ask)</span>}
                      </span>
                    </label>
                    <div className="w-44">
                      <label htmlFor={`r${i}-q${k}-s`} className="ui-label">
                        Time for this question (seconds)
                      </label>
                      <input
                        id={`r${i}-q${k}-s`}
                        type="number"
                        inputMode="numeric"
                        min={10}
                        max={900}
                        className="ui-field"
                        value={explicitBudget ?? ""}
                        placeholder={String(rule.budgetSeconds)}
                        onChange={(e) => update(setQuestionRule(round, k, { budgetSeconds: e.target.value === "" ? null : Math.round(Number(e.target.value)) }))}
                      />
                    </div>
                  </div>
                  </Disclosure>
                )}
              </li>
            );
          })}
        </ul>
        {atFloor && <Help id={`r${i}-q-floor`}>A round needs at least {MIN_QUESTIONS} questions.</Help>}
        <div className="mt-3">
          <Button
            type="button"
            size="sm"
            disabled={atCeiling}
            describedBy={atCeiling ? `r${i}-q-ceiling` : undefined}
            onClick={() => {
              update(addQuestion(round));
              say(`Question ${round.questions.length + 1} added to round ${n}.`, `r${i}-q${round.questions.length}`);
            }}
          >
            Add question
          </Button>
          {atCeiling && <Help id={`r${i}-q-ceiling`}>A round can have at most {MAX_QUESTIONS} questions.</Help>}
        </div>
      </fieldset>

      <Disclosure
        summary={<span className="text-callout">Scoring</span>}
        meta={scored ? `${round.competencies.length} ${round.competencies.length === 1 ? "competency" : "competencies"}` : "Not scored"}
      >
      <div className="flex flex-col gap-6 pt-2">
      {scored && (
        <Field
          as="select"
          id={`r${i}-probes`}
          label="Follow-up questions allowed after each core question"
          value={String(round.maxProbesPerQuestion ?? 1)}
          onChange={(e) => patch({ maxProbesPerQuestion: Number(e.target.value) })}
          help="Anna may ask up to this many follow-ups after each core question."
        >
          <option value="0">None</option>
          <option value="1">1</option>
          <option value="2">2</option>
        </Field>
      )}
      <fieldset className="min-w-0">
        <legend className="ui-label">Competencies scored from this round</legend>
        {!scored && <p className="text-caption text-ink-2">This round type is never scored.</p>}
        <div className="space-y-6">
          {round.competencies.map((c, j) => (
            <div key={c.id} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-[1fr_9rem_auto] sm:items-end">
                <input id={`r${i}-c${j}-name`} aria-label={`Competency ${j + 1} name, round ${n}`} className="ui-field" value={c.name} maxLength={60} onChange={(e) => setCompetency(j, { name: e.target.value })} />
                <select aria-label={`Weight of ${c.name}`} className="ui-field" value={c.weight} onChange={(e) => setCompetency(j, { weight: Number(e.target.value) })}>
                  {[1, 2, 3, 4, 5].map((w) => (
                    <option key={w} value={w}>
                      Weight {w}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  aria-label={`Remove competency ${c.name}`}
                  onClick={() => {
                    patch({ competencies: round.competencies.filter((_, k) => k !== j) });
                    say(`Competency ${c.name} removed from round ${n}.`, j > 0 ? `r${i}-c${j - 1}-name` : `r${i}-add-c`);
                  }}
                >
                  Remove
                </Button>
              </div>
              <textarea aria-label={`Description of ${c.name}`} className="ui-field" rows={2} value={c.description} maxLength={300} onChange={(e) => setCompetency(j, { description: e.target.value })} />
              <div className="grid gap-3 sm:grid-cols-3">
                {(["low", "mid", "high"] as const).map((level) => (
                  <div key={level}>
                    <label className="ui-label" htmlFor={`r${i}-c${j}-${level}`}>
                      {level === "low" ? "Score 1 looks like" : level === "mid" ? "Score 3 looks like" : "Score 5 looks like"}
                      <span className="sr-only">, {c.name}</span>
                    </label>
                    <textarea id={`r${i}-c${j}-${level}`} className="ui-field" rows={3} value={c.rubric[level]} maxLength={300} onChange={(e) => setCompetency(j, { rubric: { ...c.rubric, [level]: e.target.value } })} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        {scored && (
          <div className="mt-4">
            <Button
              id={`r${i}-add-c`}
              type="button"
              size="sm"
              disabled={round.competencies.length >= MAX_COMPETENCIES}
              describedBy={round.competencies.length >= MAX_COMPETENCIES ? `r${i}-c-ceiling` : undefined}
              onClick={() => {
                patch({ competencies: [...round.competencies, blankCompetency()] });
                say(`Competency added to round ${n}.`, `r${i}-c${round.competencies.length}-name`);
              }}
            >
              Add competency
            </Button>
            {round.competencies.length >= MAX_COMPETENCIES && <Help id={`r${i}-c-ceiling`}>A round can score at most {MAX_COMPETENCIES} competencies.</Help>}
          </div>
        )}
      </fieldset>
      </div>
      </Disclosure>
    </div>
  );
}
