import Link from "next/link";
import type { ReactNode } from "react";
import { ListRow } from "@/components/ui/list-row";
import { StatusChip, type StatusKey } from "@/components/ui/status-chip";
import { formatDay } from "@/lib/format";
import { MEETING_LABELS } from "@/lib/meetings/import";
import type { SecondRatingItem } from "@/lib/review/queue";
import type { QueueItem } from "./review-queue";

/** Rows shown before "Show more": enough to start on, short enough to see Jobs below. */
export const QUEUE_PREVIEW = 5;

type Interrupted = { jobId: string; title: string; count: number };

const kindText = (i: QueueItem) =>
  i.kind === "meeting" ? `Human-led${i.provider ? ` · ${MEETING_LABELS[i.provider]}` : ""}` : `AI interview${i.mode ? ` · ${i.mode === "text" ? "typed" : "voice"}` : ""}`;

/** The one chip on a row, and the words a screen reader hears for it. */
function stateOf(i: QueueItem, waiting: boolean): { chip: ReactNode; word: string; said: string } {
  if (waiting) return { chip: <StatusChip status="transcript_missing" />, word: "Import", said: "transcript not imported" };
  const key: StatusKey | null = i.reportState === "ready" ? "scorecard_ready" : i.reportState === "failed" ? "scorecard_failed" : null;
  if (key) return { chip: <StatusChip status={key} />, word: "Review", said: key === "scorecard_ready" ? "scorecard ready" : "scorecard failed" };
  return { chip: <StatusChip status="started" label="Preparing scorecard" />, word: "Review", said: "preparing scorecard" };
}

/**
 * One list for everything that needs a person. Ready-to-review interviews come first, oldest first; then
 * second ratings, interviews waiting for a transcript, and interrupted ones. Each row has one chip and a
 * chevron, and the whole row is the link. The heading's count (kept by the page) is the ready rows only.
 * "Show more" caps the whole list, whatever kind of row it is.
 */
export function NeedsReviewList({
  ready,
  waiting,
  second,
  interrupted,
  showAll,
}: {
  ready: QueueItem[];
  waiting: QueueItem[];
  second: SecondRatingItem[];
  interrupted: Interrupted[];
  showAll: boolean;
}) {
  // "Stage 2: Deep dive", with no total: a blind second rater must not learn how many stages there are. Nothing for a plain session.
  const stageText = (s?: { n: number; title: string } | null) => (s ? ` · Stage ${s.n}: ${s.title}` : "");
  const rows: ReactNode[] = [
    ...ready.map((i) => {
      const s = stateOf(i, false);
      return (
        <ListRow
          key={i.candidateId}
          href={`/dashboard/candidates/${i.candidateId}`}
          ariaLabel={`${s.word} ${i.name}, ${i.jobTitle}, ${s.said}`}
          primary={i.name}
          secondary={`${i.jobTitle}${stageText(i.stage)} · ${kindText(i)} · ${formatDay(new Date(i.completedAt))}`}
          meta={s.chip}
        />
      );
    }),
    ...second.map((i) => (
      <ListRow
        key={`second-${i.candidateId}`}
        href={`/dashboard/candidates/${i.candidateId}`}
        ariaLabel={`Rate ${i.candidateName}, ${i.jobTitle}, second rating`}
        primary={i.candidateName}
        secondary={`${i.jobTitle}${stageText(i.stage)} · You rate this one without seeing anyone else's scores`}
        meta={<span className="text-caption text-ink-2">Second rating</span>}
      />
    )),
    ...waiting.map((i) => {
      const s = stateOf(i, true);
      return (
        <ListRow
          key={`waiting-${i.candidateId}`}
          href={`/dashboard/candidates/${i.candidateId}`}
          ariaLabel={`${s.word} ${i.name}, ${i.jobTitle}, ${s.said}`}
          primary={i.name}
          secondary={`${i.jobTitle}${stageText(i.stage)} · Import the transcript to start the review`}
          meta={s.chip}
        />
      );
    }),
    ...interrupted.map((r) => (
      <ListRow
        key={`interrupted-${r.jobId}`}
        href={`/dashboard/jobs/${r.jobId}`}
        ariaLabel={`Open ${r.title}: ${r.count} ${r.count === 1 ? "interview was" : "interviews were"} interrupted`}
        primary={r.title}
        secondary={`${r.count} ${r.count === 1 ? "interview was" : "interviews were"} interrupted by a lost connection and can be reopened`}
        meta={<StatusChip status="connection_lost" />}
      />
    )),
  ];
  const total = rows.length;
  const shown = showAll ? rows : rows.slice(0, QUEUE_PREVIEW);
  const hidden = total - shown.length;
  return (
    <>
      <ul className="ui-divide">{shown}</ul>
      {hidden > 0 && (
        <p className="mt-3">
          <Link href="/dashboard?queue=all#to-review" className="ui-btn ui-btn-quiet ui-btn-sm">
            Show {hidden} more
          </Link>
        </p>
      )}
      {showAll && total > QUEUE_PREVIEW && (
        <p className="mt-3">
          <Link href="/dashboard#to-review" className="ui-btn ui-btn-quiet ui-btn-sm">
            Show fewer
          </Link>
        </p>
      )}
    </>
  );
}
