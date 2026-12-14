import { setAllowText } from "@/app/dashboard/actions";
import { AdjustInvite } from "@/components/jobs/adjust-invite";
import { RegenerateLink } from "@/components/review/regenerate-link";
import { ReopenInterview } from "@/components/review/reopen-interview";
import { Button, LinkButton } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ListRow } from "@/components/ui/list-row";
import { StatusChip, type StatusKey } from "@/components/ui/status-chip";
import { formatDay } from "@/lib/format";
import { inviteStatus } from "@/lib/invite";
import { MEETING_LABELS } from "@/lib/meetings/import";
import type { Candidate } from "@/lib/db/schema";
import { decisionKey } from "./compare-cells";

/** What happened to a finished interview, in words, when it did not simply end. */
function endNote(c: Candidate): string | null {
  switch (c.endedReason) {
    case "transcript_imported":
      return "Transcript imported";
    case "time_limit":
      return "Closed at time limit";
    case "completed":
    case "connection_lost":
    case null:
      return null;
    default:
      return "Ended early by candidate";
  }
}

/**
 * One candidate on a job: name and email, status chips, and visible actions named for the person.
 * Which actions exist depends on the state, as before: review or view, a new link for an unused or expired
 * link, typed answers and adjustments for an unused AI link, reopen for a lost connection. No AI band or
 * score is shown here; a reviewer reads those on the candidate page, under the job's review mode.
 */
function CandidateRow({ c, demo, blind, primary }: { c: Candidate; demo: boolean; blind: boolean; primary: boolean }) {
  const status = inviteStatus(c);
  const deleted = Boolean(c.deletedAt);
  const lost = status === "completed" && c.endedReason === "connection_lost";
  const viewable = !deleted && (status === "completed" || status === "started" || c.kind === "meeting");
  // A blind second rater sees no decision, so the row reads as "to review" for them too.
  const decided = c.decision !== null && !blind;
  const note = status === "completed" ? endNote(c) : null;
  const when =
    status === "invited" ? `Link made, not opened yet. Expires ${formatDay(c.tokenExpiresAt)}` : status === "expired" ? `Expired ${formatDay(c.tokenExpiresAt)}` : status === "completed" ? formatDay(c.completedAt) : null;
  const statusKey: StatusKey = lost ? "connection_lost" : status;
  const askedToType = !deleted && status === "invited" && c.kind !== "meeting" && Boolean(c.adjustmentRequestedAt) && !c.allowText;

  const label = (verb: string) => `${verb} ${c.name}`;
  return (
    <ListRow
      // An unstarted invite opens too: its page says so, and holds the new-link and delete controls.
      href={!deleted ? `/dashboard/candidates/${c.id}` : undefined}
      ariaLabel={!deleted ? `${c.name}, ${statusKey.replace("_", " ")}` : undefined}
      primary={c.name}
      secondary={
        <>
          <span className="break-words">{deleted ? "Data deleted" : c.email}</span>
          {c.kind === "meeting" && c.meetingProvider && !deleted && (
            <span className="block">
              Human-led on {MEETING_LABELS[c.meetingProvider]} · {c.consentDeclinedAt ? "declined transcript use" : c.consentAt ? "agreed to transcript use" : "not agreed yet"}
            </span>
          )}
          {!deleted && status === "invited" && c.kind !== "meeting" && <AdjustInvite candidateId={c.id} name={c.name} timeFactor={c.timeFactor} allowText={c.allowText} />}
        </>
      }
      meta={
        <>
          {deleted ? <StatusChip status="deleted_candidate" /> : <StatusChip status={statusKey} />}
          {status === "completed" && !deleted && !blind && <StatusChip status={decisionKey(c.decision)} />}
          {status === "completed" && !deleted && c.reportStatus === "failed" && <StatusChip status="scorecard_failed" />}
          {demo && !deleted && (
            <span className="inline-flex items-center gap-1 text-caption font-medium text-attn">
              <Icon name="alert" size={14} />
              Demo scoring
            </span>
          )}
          {askedToType && (
            <span className="inline-flex items-center gap-1 text-caption font-medium text-attn">
              <Icon name="info" size={14} />
              Asked to answer by typing
            </span>
          )}
          {(when || note) && (
            <span className="num text-caption text-ink-3">
              {[when, note].filter(Boolean).join(" · ")}
            </span>
          )}
        </>
      }
      actions={
        deleted ? undefined : (
          <>
            {viewable && (
              <LinkButton
                href={`/dashboard/candidates/${c.id}`}
                size="sm"
                variant={primary ? "primary" : "default"}
                aria-label={label(status === "completed" ? (decided ? "View" : "Review") : status === "started" ? "View progress for" : "View")}
              >
                {status === "completed" ? (decided ? "View" : "Review") : status === "started" ? "View progress" : "View"}
              </LinkButton>
            )}
            {lost && c.kind !== "meeting" && !decided && <ReopenInterview candidateId={c.id} />}
            {(status === "invited" || status === "expired") && <RegenerateLink candidateId={c.id} />}
            {/* Once allowed, "Typed answers allowed" and Adjust above already say so and undo it: no second copy here. */}
            {status === "invited" && c.kind !== "meeting" && !c.allowText && (
              <form action={setAllowText.bind(null, c.id, !c.allowText)}>
                <Button size="sm" variant="quiet" aria-label={`Allow typed answers for ${c.name}`}>
                  Allow typed answers
                </Button>
              </form>
            )}
          </>
        )
      }
    />
  );
}

/** Waiting for a decision from this viewer: finished, not deleted, and (for a blind rater) always. */
export const needsYou = (c: Candidate, blind: boolean) => !c.deletedAt && inviteStatus(c) === "completed" && (c.decision === null || blind);

/** Needs-you first, longest waiting first; then everyone else, newest first. The input is newest first. */
export function orderPeople(people: Candidate[], blindIds: ReadonlySet<string>): Candidate[] {
  const wait = people.filter((c) => needsYou(c, blindIds.has(c.id))).sort((a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0));
  const rest = people.filter((c) => !needsYou(c, blindIds.has(c.id)));
  return [...wait, ...rest];
}

/** ONE primary per list: the first person to review. Every other Review is a secondary button. */
export function CandidateList({ people, demoIds, blindIds }: { people: Candidate[]; demoIds: ReadonlySet<string>; blindIds: ReadonlySet<string> }) {
  const first = people.find((c) => needsYou(c, blindIds.has(c.id)))?.id;
  return (
    <ul className="ui-divide">
      {people.map((c) => (
        <CandidateRow key={c.id} c={c} demo={demoIds.has(c.id)} blind={blindIds.has(c.id)} primary={c.id === first} />
      ))}
    </ul>
  );
}
