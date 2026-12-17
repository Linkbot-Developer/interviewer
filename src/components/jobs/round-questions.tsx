"use client";

import { Button } from "@/components/ui/button";
import { Help } from "@/components/ui/field";
import { Disclosure } from "@/components/ui/sheet";
import type { Round } from "@/lib/guide/schema";
import { addQuestion, removeQuestion, ruleOf, setQuestionRule, setQuestionText } from "./guide-rules";
import type { Say } from "./round-editor";

const MIN_QUESTIONS = 3;
const MAX_QUESTIONS = 6;

/** The question rules a scored round sets per question: core, must-ask and time. */
function QuestionRules({ round, i, k, update }: { round: Round; i: number; k: number; update: (next: Round) => void }) {
  const rule = ruleOf(round, k);
  const explicitBudget = round.questionRules?.[round.questions[k]!]?.budgetSeconds;
  return (
    <Disclosure summary={<span className="text-caption">Question {k + 1} rules</span>} meta={`${rule.core ? "Core" : "Optional"}${rule.mustAsk ? " · must-ask" : ""} · ${rule.budgetSeconds} s`}>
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
  );
}

/** A round's questions, with add and remove kept between the minimum and maximum count. */
export function RoundQuestions({ round, i, scored, update, say }: { round: Round; i: number; scored: boolean; update: (next: Round) => void; say: Say }) {
  const n = i + 1;
  const atFloor = round.questions.length <= MIN_QUESTIONS;
  const atCeiling = round.questions.length >= MAX_QUESTIONS;

  return (
    <fieldset className="min-w-0">
      <legend className="ui-label">
        {scored ? "Questions (asked as written)" : "Starting questions"}
        <span className="ui-label-mark">
          {" "}
          ({round.questions.length} now; {MIN_QUESTIONS} to {MAX_QUESTIONS} allowed)
        </span>
      </legend>
      <ul className="space-y-4">
        {round.questions.map((q, k) => (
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
            {scored && <QuestionRules round={round} i={i} k={k} update={update} />}
          </li>
        ))}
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
  );
}
