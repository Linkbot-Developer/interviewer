import Link from "next/link";
import type { ReactNode } from "react";
import { countWith } from "@/components/dashboard/words";
import { ListRow } from "@/components/ui/list-row";
import { StatusChip } from "@/components/ui/status-chip";
import { formatDay } from "@/lib/format";
import { MEETING_LABELS } from "@/lib/meetings/import";
import type { SecondRatingItem } from "@/lib/review/queue";
import type { Interrupted, QueueItem } from "./review-queue";

const QUEUE_PREVIEW = 5;

const kindText = (i: QueueItem) =>
  i.kind === "meeting" ? `Human-led${i.provider ? ` · ${MEETING_LABELS[i.provider]}` : ""}` : `AI interview${i.mode ? ` · ${i.mode === "text" ? "typed" : "voice"}` : ""}`;

const stageText = (s?: { n: number; title: string } | null) => (s ? ` · Stage ${s.n}: ${s.title}` : "");

/** The chip on a ready row, and the words a screen reader hears for it. */
function scorecardState(i: QueueItem): { chip: ReactNode; said: string } {
  if (i.reportState === "ready") return { chip: <StatusChip status="scorecard_ready" />, said: "scorecard ready" };
  if (i.reportState === "failed") return { chip: <StatusChip status="scorecard_failed" />, said: "scorecard failed" };
  return { chip: <StatusChip status="started" label="Preparing scorecard" />, said: "preparing scorecard" };
}

/**
 * One list of everything that needs a person: ready interviews, second ratings, interviews waiting for a transcript,
 * then interrupted ones. Without `showAll`, the whole list is capped at QUEUE_PREVIEW rows.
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
  const rows: ReactNode[] = [
    ...ready.map((i) => {
      const s = scorecardState(i);
      return (
        <ListRow
          key={i.candidateId}
          href={`/dashboard/candidates/${i.candidateId}`}
          ariaLabel={`Review ${i.name}, ${i.jobTitle}, ${s.said}`}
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
    ...waiting.map((i) => (
      <ListRow
        key={`waiting-${i.candidateId}`}
        href={`/dashboard/candidates/${i.candidateId}`}
        ariaLabel={`Import ${i.name}, ${i.jobTitle}, transcript not imported`}
        primary={i.name}
        secondary={`${i.jobTitle}${stageText(i.stage)} · Import the transcript to start the review`}
        meta={<StatusChip status="transcript_missing" />}
      />
    )),
    ...interrupted.map((r) => {
      const lost = countWith(r.count, "interview", "was", "were");
      return (
        <ListRow
          key={`interrupted-${r.jobId}`}
          href={`/dashboard/jobs/${r.jobId}`}
          ariaLabel={`Open ${r.title}: ${lost} interrupted`}
          primary={r.title}
          secondary={`${lost} interrupted by a lost connection and can be reopened`}
          meta={<StatusChip status="connection_lost" />}
        />
      );
    }),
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
