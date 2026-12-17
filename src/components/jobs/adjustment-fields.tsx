"use client";

import { Field } from "@/components/ui/field";

/** Extra-time allowances, in percent of standard time: the same list as TIME_FACTORS on the server. */
export const TIME_OPTIONS = [
  { value: 100, label: "None" },
  { value: 125, label: "25%" },
  { value: 150, label: "50%" },
  { value: 200, label: "100%" },
] as const;

export const timeFactorLabel = (factor: number) => TIME_OPTIONS.find((o) => o.value === factor)?.label ?? `${factor - 100}%`;

/** Extra time for one person, the one adjustment an AI interview takes. Controlled by its parent. Interviews are spoken: there is no typed-answers option. */
export function AdjustmentFields({ idPrefix, timeFactor, onTimeFactor }: { idPrefix: string; timeFactor: number; onTimeFactor: (factor: number) => void }) {
  return (
    <Field
      as="select"
      id={`${idPrefix}-time`}
      name="timeFactor"
      label="Extra time"
      value={String(timeFactor)}
      onChange={(e) => onTimeFactor(Number(e.target.value))}
      help="An adjustment set on the link. It lengthens every part of the interview and the pause before a silence is noted. It is not used in the assessment."
    >
      {TIME_OPTIONS.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Field>
  );
}
