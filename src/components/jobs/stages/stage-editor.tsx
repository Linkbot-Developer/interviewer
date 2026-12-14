"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Help } from "@/components/ui/field";
import { Note } from "@/components/ui/note";
import { Segmented } from "@/components/ui/segmented";
import { Disclosure } from "@/components/ui/sheet";
import type { Guide } from "@/lib/guide/schema";
import type { StageDef, StageMode, StageProvider } from "@/lib/stages/types";
import { assignRound, relength, stageOfRound, stagePresets, validateStagePlan } from "./stage-plan";

const PROVIDERS: { value: StageProvider; label: string }[] = [
  { value: "zoom", label: "Zoom" },
  { value: "google", label: "Google Meet" },
  { value: "microsoft", label: "Microsoft Teams" },
  { value: "lark", label: "Lark" },
];
const MEETING_LENGTHS = [15, 30, 45, 60, 90];
const MAX_STAGES = 5;
const CUSTOM = "custom";

const newStageId = () => `s_${Math.random().toString(36).slice(2, 8)}`;

/**
 * Groups the guide's rounds into stages (a draft, staged job only). A stage select per round, no dragging. What it edits is held by the
 * guide editor, and the one Save there covers the guide and the stages. The server checks the plan; the lines shown here are the same
 * check run early, so they inform and never block: what Save answers is what counts.
 */
export function StageEditor({ guide, mode, stages, onChange }: { guide: Guide; mode: StageMode; stages: StageDef[]; onChange: (next: StageDef[]) => void }) {
  const presets = stagePresets(guide);
  // The chosen preset keeps its name while the grouping still matches it; the first match is what the new-job form picked.
  const shape = (s: StageDef[]) => JSON.stringify(s.map((x) => x.roundIds));
  const [picked, setSource] = useState<string | null>(null);
  const matching = presets.find((p) => shape(p.stages) === shape(stages))?.id;
  const source = picked && presets.find((p) => p.id === picked && shape(p.stages) === shape(stages)) ? picked : (matching ?? CUSTOM);
  const check = validateStagePlan(guide, mode, stages);
  const patch = (i: number, p: Partial<StageDef>) => onChange(relength(guide, stages.map((s, k) => (k === i ? { ...s, ...p } : s))));
  const competencies = (ids: string[]) => guide.rounds.filter((r) => ids.includes(r.id)).flatMap((r) => r.competencies);

  return (
    <div className="flex flex-col gap-6">
      <Segmented
        name="stagePlanSource"
        legend="Start from"
        variant="cards"
        value={source}
        onChange={(v) => {
          const id = v ?? CUSTOM;
          setSource(id);
          const p = presets.find((x) => x.id === id);
          if (p) onChange(p.stages);
        }}
        options={[...presets.map((p) => ({ value: p.id, label: p.label })), { value: CUSTOM, label: "Custom" }]}
      />

      {(check.issues.length > 0 || check.warnings.length > 0) && (
        <Note tier="attention" title={check.issues.length > 0 ? "Fix these before publishing:" : "Worth a look:"}>
          <ul className="list-disc pl-6">
            {[...check.issues, ...check.warnings].map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Note>
      )}

      <ol className="flex flex-col gap-6">
        {stages.map((s, i) => {
          const earlier = competencies(stages.slice(0, i).flatMap((x) => x.roundIds));
          const unique = [...new Map(earlier.map((c) => [c.id, c])).values()];
          return (
            <li key={s.id} className="flex flex-col gap-4 rounded-card border border-rule p-4">
              <p className="text-callout">
                Stage {i + 1} of {stages.length}
              </p>
              <Field id={`st${i}-title`} label="Title" value={s.title} maxLength={60} onChange={(e) => patch(i, { title: e.target.value })} />
              <div className="grid gap-4 sm:grid-cols-3">
                <Field
                  as="select"
                  id={`st${i}-kind`}
                  label="Run by"
                  value={s.kind}
                  onChange={(e) => patch(i, e.target.value === "meeting" ? { kind: "meeting", provider: s.provider ?? "zoom", lengthMin: 30 } : { kind: "ai", provider: undefined })}
                >
                  <option value="ai">AI interviewer (Anna)</option>
                  <option value="meeting">A person, in a meeting</option>
                </Field>
                {s.kind === "meeting" ? (
                  <>
                    <Field as="select" id={`st${i}-provider`} label="Platform" value={s.provider ?? "zoom"} onChange={(e) => patch(i, { provider: e.target.value as StageProvider })}>
                      {PROVIDERS.map((p) => (
                        <option key={p.value} value={p.value}>
                          {p.label}
                        </option>
                      ))}
                    </Field>
                    <Field as="select" id={`st${i}-len`} label="Length" value={String(s.lengthMin)} onChange={(e) => patch(i, { lengthMin: Number(e.target.value) })}>
                      {[...new Set([...MEETING_LENGTHS, s.lengthMin])].sort((a, b) => a - b).map((m) => (
                        <option key={m} value={m}>
                          {m} minutes
                        </option>
                      ))}
                    </Field>
                  </>
                ) : (
                  <div>
                    <p className="ui-label">Length</p>
                    <p className="text-body num">{s.lengthMin} min</p>
                    <Help>Added up from its rounds.</Help>
                  </div>
                )}
              </div>
              {i > 0 && unique.length > 0 && (
                <Disclosure summary={<span className="text-caption">Things to probe from earlier stages (optional)</span>} meta={s.gaps?.length ? `${s.gaps.length} picked` : undefined}>
                  <fieldset className="pt-2">
                    <legend className="sr-only">Competencies to probe again in stage {i + 1}</legend>
                    <ul className="flex flex-col gap-2">
                      {unique.map((c) => (
                        <li key={c.id}>
                          <label className="text-body flex min-h-6 items-center gap-2">
                            <input
                              type="checkbox"
                              className="size-4"
                              checked={s.gaps?.includes(c.id) ?? false}
                              onChange={(e) => patch(i, { gaps: e.target.checked ? [...(s.gaps ?? []), c.id] : (s.gaps ?? []).filter((g) => g !== c.id) })}
                            />
                            {c.name}
                          </label>
                        </li>
                      ))}
                    </ul>
                    <Help>The interviewer is told these topics. It is never told earlier scores or answers.</Help>
                  </fieldset>
                </Disclosure>
              )}
              {stages.length > 2 && (
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="quiet"
                    aria-label={`Remove stage ${i + 1}`}
                    onClick={() => onChange(stages.filter((_, k) => k !== i))}
                  >
                    Remove stage
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <div>
        <Button
          type="button"
          size="sm"
          variant="quiet"
          disabled={stages.length >= MAX_STAGES}
          describedBy={stages.length >= MAX_STAGES ? "add-stage-why" : undefined}
          onClick={() => onChange([...stages, { id: newStageId(), title: `Stage ${stages.length + 1}`, roundIds: [], kind: "ai", lengthMin: 1 }])}
        >
          Add stage
        </Button>
        {stages.length >= MAX_STAGES && <Help id="add-stage-why">A job can have at most {MAX_STAGES} stages.</Help>}
      </div>

      <p className="text-caption text-ink-2">Choose each round’s stage on its row below.</p>
    </div>
  );
}

/** The one place a round is given a stage: a select on the round's own row in the guide editor (no second list of rounds). */
export function RoundStagePick({ guide, stages, roundId, index, onChange }: { guide: Guide; stages: StageDef[]; roundId: string; index: number; onChange: (next: StageDef[]) => void }) {
  const at = stageOfRound(stages, roundId);
  return (
    <Field as="select" id={`round-stage-${index}`} label="Stage" value={String(at)} onChange={(e) => onChange(assignRound(guide, stages, roundId, Number(e.target.value)))}>
      {at < 0 && <option value="-1">No stage</option>}
      {stages.map((s, i) => (
        <option key={s.id} value={i}>
          Stage {i + 1}: {s.title || "Untitled"}
        </option>
      ))}
    </Field>
  );
}
