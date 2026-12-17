import { cx } from "@/components/ui/cx";

/** The provenance tag on everything the AI wrote or scored. Sans, quiet, in words: never colour alone. */
export function AiTag() {
  return <span className="text-caption inline-flex items-center rounded-full bg-desk px-2 font-medium text-ink-2">AI draft</span>;
}

/**
 * A 1 to 5 score as five squares, filled up to the score, in ink: shape and count carry it, not colour.
 * Decorative: the figure beside it is the text a screen reader reads.
 */
export function ScoreSquares({ value, of = 5 }: { value: number; of?: number }) {
  return (
    <span className="inline-flex gap-0.5" aria-hidden>
      {Array.from({ length: of }, (_, i) => (
        <span key={i} className={cx("size-2.5 rounded-[2px]", i < value ? "bg-ink-2" : "shadow-[inset_0_0_0_1px_var(--color-edge)]")} />
      ))}
    </span>
  );
}
