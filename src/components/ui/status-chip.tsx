import { cx } from "./cx";
import { Icon, type IconName } from "./icon";

export type StatusKey =
  | "invited" | "started" | "completed" | "expired" | "connection_lost" | "withdrawn"
  | "draft" | "published" | "scorecard_ready" | "scorecard_failed" | "transcript_missing"
  | "no_decision" | "shortlist" | "hold" | "reject" | "over_time" | "disabled" | "deleted_candidate" | "adjustment"
  // Multi-stage interviews
  | "advanced" | "missed" | "cancelled" | "scheduled" | "link_sent"
  // The stored stage decision `proceed` (a recruiter's click), shown as "Advanced"
  | "proceed";

type Tone = "neutral" | "ok" | "attention" | "problem" | "info";

// The single source for every status in the product: icon, tone and word.
// A rejection is a human decision, not a failure, so "reject" is neutral.
const STATUS: Record<StatusKey, { icon: IconName; tone: Tone; word: string }> = {
  invited: { icon: "link", tone: "neutral", word: "Not started" },
  started: { icon: "clock", tone: "info", word: "In progress" },
  completed: { icon: "check", tone: "ok", word: "Completed" },
  expired: { icon: "clock", tone: "attention", word: "Expired" },
  connection_lost: { icon: "alert", tone: "attention", word: "Connection lost" },
  withdrawn: { icon: "x", tone: "neutral", word: "Withdrawn" },
  draft: { icon: "file", tone: "attention", word: "Draft" },
  published: { icon: "check", tone: "neutral", word: "Published" },
  scorecard_ready: { icon: "check", tone: "ok", word: "Scorecard ready" },
  scorecard_failed: { icon: "alert", tone: "problem", word: "Scorecard failed" },
  transcript_missing: { icon: "file", tone: "attention", word: "Transcript not imported" },
  no_decision: { icon: "info", tone: "neutral", word: "No decision yet" },
  shortlist: { icon: "check", tone: "ok", word: "Shortlisted" },
  hold: { icon: "pause", tone: "attention", word: "On hold" },
  reject: { icon: "x", tone: "neutral", word: "Rejected" },
  over_time: { icon: "alert", tone: "attention", word: "Over time" },
  disabled: { icon: "pause", tone: "attention", word: "Disabled" },
  deleted_candidate: { icon: "x", tone: "neutral", word: "Deleted candidate" },
  adjustment: { icon: "clock", tone: "info", word: "Extra time" },
  advanced: { icon: "check", tone: "ok", word: "Advanced" },
  missed: { icon: "clock", tone: "attention", word: "Missed" },
  cancelled: { icon: "x", tone: "neutral", word: "Cancelled" },
  scheduled: { icon: "clock", tone: "info", word: "Scheduled" },
  link_sent: { icon: "link", tone: "neutral", word: "Link made" },
  // Same family as "shortlist" (ok), a different shape (arrow, not tick) and word, so the two never read alike.
  proceed: { icon: "next", tone: "ok", word: "Advanced" },
};

const TONE: Record<Tone, string | false> = {
  neutral: false,
  ok: "ui-tone-ok",
  attention: "ui-tone-attention",
  problem: "ui-tone-problem",
  info: "ui-tone-info",
};

/**
 * Icon plus word, squared, never colour alone.
 * `label` replaces the word, for the statuses that carry a number: "Over by 4 min", "Extra time 25%".
 */
export function StatusChip({ status, label }: { status: StatusKey; label?: string }) {
  const s = STATUS[status];
  return (
    <span className={cx("ui-chip", TONE[s.tone])}>
      <Icon name={s.icon} size={14} />
      {label ?? s.word}
    </span>
  );
}
