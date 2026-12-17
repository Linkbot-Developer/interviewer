"use client";

import { Field } from "@/components/ui/field";
import { Note } from "@/components/ui/note";
import { ROUND_LABELS, ROUND_TYPES, UNSCORED_ROUNDS, type Round, type RoundType } from "@/lib/guide/schema";
import { RoundQuestions } from "./round-questions";
import { rid, RoundScoring } from "./round-scoring";

export const blankRound = (): Round => ({
  id: rid("r"),
  type: "situational",
  title: "New round",
  goal: "What this round should find out.",
  minutes: 3,
  questions: ["First question for this round?", "Second question for this round?", "Third question for this round?"],
  competencies: [],
});

/** Announces a change to screen readers and moves focus to `focusId`. */
export type Say = (message: string, focusId?: string) => void;

/** Edits one round: type, minutes, title, goal, questions with their rules, and the competencies it scores. */
export function RoundEditor({ round, index: i, issues, update, say }: { round: Round; index: number; issues: string[]; update: (next: Round) => void; say: Say }) {
  const scored = !UNSCORED_ROUNDS.includes(round.type);
  const n = i + 1;
  const patch = (p: Partial<Round>) => update({ ...round, ...p });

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

      <RoundQuestions round={round} i={i} scored={scored} update={update} say={say} />
      <RoundScoring round={round} i={i} scored={scored} update={update} say={say} />
    </div>
  );
}
