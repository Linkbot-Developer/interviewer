import { cx } from "@/components/ui/cx";

/** The "AI draft" tag on everything the AI wrote or scored. */
export function AiTag() {
  return <span className="text-caption inline-flex items-center rounded-full bg-desk px-2 font-medium text-ink-2">AI draft</span>;
}

/** A score as a row of squares filled up to the score, hidden from screen readers. */
export function ScoreSquares({ value, of = 5 }: { value: number; of?: number }) {
  return (
    <span className="inline-flex gap-0.5" aria-hidden>
      {Array.from({ length: of }, (_, i) => (
        <span key={i} className={cx("size-2.5 rounded-[2px]", i < value ? "bg-ink-2" : "shadow-[inset_0_0_0_1px_var(--color-edge)]")} />
      ))}
    </span>
  );
}
