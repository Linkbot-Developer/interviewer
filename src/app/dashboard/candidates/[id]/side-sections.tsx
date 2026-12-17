import type { ReactNode } from "react";
import { auditActor, auditDetail, auditLabel, competencyOf, groupActivity } from "@/components/review/audit-labels";
import { Disclosure } from "@/components/ui/sheet";
import type { auditLog, Candidate } from "@/lib/db/schema";
import { formatDate } from "@/lib/format";
import type { SkippedQuestion } from "@/lib/interview/state";
import { MEETING_LABELS } from "@/lib/meetings/import";
import type { PageNote } from "./notes";

const SKIP_WHY = {
  short_on_time: "The round ended before this question was asked.",
  total_time: "The interview reached its total time before this question was asked.",
} as const;
const SKIP_WHY_FALLBACK = "This question was not asked.";

/** A disclosure summary label with an id for in-page anchors. */
export const Title = ({ id, children }: { id: string; children: ReactNode }) => <span id={id}>{children}</span>;

export function NotAskedQuestions({ skipped, roundTitle }: { skipped: SkippedQuestion[]; roundTitle: Map<string, string> }) {
  return (
    <Disclosure summary={<Title id="not-asked">Questions not asked</Title>} meta={String(skipped.length)}>
      <ul className="text-body space-y-3">
        {skipped.map((s, i) => (
          <li key={i}>
            <span className="font-medium">{s.question}</span>
            {s.mustAsk && <span className="text-caption ml-2 text-ink-2">Must-ask</span>}
            <span className="text-caption block text-ink-2">{SKIP_WHY[s.reason as keyof typeof SKIP_WHY] ?? SKIP_WHY_FALLBACK} {roundTitle.get(s.roundId) ?? ""}</span>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/** The candidate's audit trail, repeated entries grouped, a score change naming its competency. */
export function ActivityList({ trail, names }: { trail: (typeof auditLog.$inferSelect)[]; names: Map<string, string> }) {
  return (
    <ul className="text-body space-y-3">
      {groupActivity(trail).map(({ entry: a, count }) => {
        const target = a.action === "reviewer_score_set" || a.action === "second_rating_saved" ? names.get(competencyOf(a.detail) ?? "") : undefined;
        const detail = auditDetail(a.action, a.detail);
        return (
          <li key={a.id}>
            <span className="font-medium">{auditLabel(a.action)}{target ? `: ${target}` : ""}</span>
            {count > 1 && <span className="num text-ink-2"> ×{count}</span>}
            {detail && <span className="text-ink-2"> · {detail}</span>}
            <div className="text-caption text-ink-3">{auditActor(a.actor).text} · <span className="num">{formatDate(a.createdAt)}</span></div>
          </li>
        );
      })}
    </ul>
  );
}

type DetailsProps = {
  candidate: Pick<Candidate, "meetingProvider" | "mode" | "timeFactor">;
  meeting: boolean;
  roundsCovered: number;
  roundCount: number;
  notes: PageNote[];
};

export function ReviewDetails({ candidate, meeting, roundsCovered, roundCount, notes }: DetailsProps) {
  return (
    <Disclosure summary={<Title id="details">Details</Title>}>
      <dl className="text-body grid gap-x-6 gap-y-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <dt className="text-ink-3">Interview</dt>
        <dd>{meeting && candidate.meetingProvider ? `Human-led interview on ${MEETING_LABELS[candidate.meetingProvider]}` : candidate.mode === "text" ? "Text mode" : "Voice mode"}</dd>
        {!meeting && (
          <>
            <dt className="text-ink-3">Rounds answered</dt>
            <dd className="num">{roundsCovered} of {roundCount}</dd>
          </>
        )}
        {candidate.timeFactor > 100 && (
          <>
            <dt className="text-ink-3">Adjustments</dt>
            <dd>
              {`Extra time ${candidate.timeFactor - 100}%`}
              <span className="text-caption block text-ink-3">Set when the candidate was invited. They change how the interview runs, not the assessment.</span>
            </dd>
          </>
        )}
      </dl>
      {notes.length > 0 && (
        <ul className="text-body mt-4 space-y-2 text-ink-2">
          {notes.map((n) => (
            <li key={n.key}>{n.title ? `${n.title} ` : ""}{n.body}</li>
          ))}
        </ul>
      )}
    </Disclosure>
  );
}
