import { cx } from "@/components/ui/cx";

const STEPS = ["Notice", "Device check", "Interview"] as const;

export function StepLine({ step }: { step: 1 | 2 | 3 }) {
  const of = STEPS.length;
  const label = STEPS[step - 1];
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
