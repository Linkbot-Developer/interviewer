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

/**
 * Extra time and typed answers for one person. Controlled by its parent.
 * `formName`: when the fields are submitted as a form, the checkbox itself has no name and ONE hidden input
 * carries `allowText` as "true" or "false". A checkbox that is off sends nothing, and a hidden "false" next
 * to a named checkbox would be two values for one name, of which FormData.get() returns the first.
 */
export function AdjustmentFields({
  idPrefix,
  timeFactor,
  allowText,
  onTimeFactor,
  onAllowText,
  formName,
}: {
  idPrefix: string;
  timeFactor: number;
  allowText: boolean;
  onTimeFactor: (factor: number) => void;
  onAllowText: (allow: boolean) => void;
  formName?: boolean;
}) {
  return (
    <div className="space-y-4">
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
      <div>
        <label className="flex min-h-6 items-start gap-2 text-body">
          <input
            type="checkbox"
            className="mt-[3px] size-4 shrink-0"
            checked={allowText}
            onChange={(e) => onAllowText(e.target.checked)}
            aria-describedby={`${idPrefix}-text-help`}
          />
          <span>Allow typed answers</span>
        </label>
        {formName && <input type="hidden" name="allowText" value={allowText ? "true" : "false"} />}
        <p id={`${idPrefix}-text-help`} className="ui-help pl-6">
          Interviews are taken by voice; candidates cannot type. Tick this only as an adjustment for a candidate who cannot answer by speaking. The review page shows which answers were typed.
        </p>
      </div>
    </div>
  );
}
