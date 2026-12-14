import { cx } from "@/components/ui/cx";
import { StatusChip as Chip } from "@/components/ui/status-chip";
import type { InviteStatus } from "@/lib/invite";
import { BAND_LABELS, type Band } from "@/lib/report/schema";

// Thin wrappers over the shared StatusChip. The export names stay until f2 and f3 import the shared
// component directly.

/** The invite state of a candidate: invited, in progress, completed or expired. */
export function StatusChip({ status }: { status: InviteStatus }) {
  return <Chip status={status} />;
}

/**
 * The reviewer's decision, or "No decision yet". A rejection is neutral: it is a human decision, not a failure.
 * `proceed` is the stored value of a stage decision and reads "Advanced".
 */
export function DecisionChip({ decision }: { decision: "shortlist" | "hold" | "reject" | "proceed" | null }) {
  return <Chip status={decision ?? "no_decision"} />;
}

export function BandChip({ band }: { band: Band }) {
  return (
    <span className="ui-chip relative">
      {BAND_LABELS[band].label}
      <span className="sr-only">: {BAND_LABELS[band].hint}</span>
    </span>
  );
}

/** Five pips for a 1-5 score; null renders as "no evidence". */
export function ScorePips({ score }: { score: number | null }) {
  if (score === null) return <span className="text-sm text-ink-3">Not enough evidence</span>;
  return (
    <span className="relative inline-flex items-center gap-2">
      <span className="flex gap-0.5" aria-hidden>
        {[1, 2, 3, 4, 5].map((i) => (
          <span key={i} className={cx("h-2 w-5 rounded-meter", i <= score ? "bg-ink" : "bg-rule")} />
        ))}
      </span>
      <span className="num text-sm font-semibold" aria-hidden>{score}/5</span>
      <span className="sr-only">{score} out of 5</span>
    </span>
  );
}
