"use client";

import { Button } from "@/components/ui/button";
import { Field, Help } from "@/components/ui/field";
import { Disclosure } from "@/components/ui/sheet";
import type { Competency, Round } from "@/lib/guide/schema";
import type { Say } from "./round-editor";

const MAX_COMPETENCIES = 4;

export const rid = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;

const RUBRIC_LABELS = { low: "Score 1 looks like", mid: "Score 3 looks like", high: "Score 5 looks like" } as const;

const blankCompetency = (): Competency => ({
  id: rid("c"),
  name: "New competency",
  description: "What a good answer shows.",
  weight: 3,
  rubric: { low: "Describe an answer worth 1.", mid: "Describe an answer worth 3.", high: "Describe an answer worth 5." },
});

/** A round's follow-up limit and the competencies it scores, each with a weight and a three-level rubric. */
export function RoundScoring({ round, i, scored, update, say }: { round: Round; i: number; scored: boolean; update: (next: Round) => void; say: Say }) {
  const n = i + 1;
  const patch = (p: Partial<Round>) => update({ ...round, ...p });
  const setCompetency = (j: number, p: Partial<Competency>) => patch({ competencies: round.competencies.map((c, k) => (k === j ? { ...c, ...p } : c)) });
  const full = round.competencies.length >= MAX_COMPETENCIES;

  return (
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
                        {RUBRIC_LABELS[level]}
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
                disabled={full}
                describedBy={full ? `r${i}-c-ceiling` : undefined}
                onClick={() => {
                  patch({ competencies: [...round.competencies, blankCompetency()] });
                  say(`Competency added to round ${n}.`, `r${i}-c${round.competencies.length}-name`);
                }}
              >
                Add competency
              </Button>
              {full && <Help id={`r${i}-c-ceiling`}>A round can score at most {MAX_COMPETENCIES} competencies.</Help>}
            </div>
          )}
        </fieldset>
      </div>
    </Disclosure>
  );
}
