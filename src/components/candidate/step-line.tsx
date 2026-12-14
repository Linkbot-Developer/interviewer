import { cx } from "@/components/ui/cx";

/** The journey in three steps: Notice, Device check, Interview. Words say where you are; the three segments are only decoration. Not tabs, not chips. */
export const STEPS = ["Notice", "Device check", "Interview"] as const;

export function StepLine({ step, of = STEPS.length, label }: { step: number; of?: number; label: string }) {
  return (
    <p className="text-caption flex items-center gap-2 text-ink-2">
      <span aria-hidden className="flex gap-1">
        {Array.from({ length: of }, (_, i) => (
          <i key={i} className={cx("block h-1 w-6 rounded-full", i < step ? "bg-accent-ink" : "bg-rule")} />
        ))}
      </span>
      <span>
        Step {step} of {of}: {label}
      </span>
    </p>
  );
}
