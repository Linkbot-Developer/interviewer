import type { StatusKey } from "@/components/ui/status-chip";
import { formatDay } from "@/lib/format";
import { inviteStatus, type InviteStatus } from "@/lib/invite";
import { MEETING_LABELS } from "@/lib/meetings/import";
import type { Candidate } from "@/lib/db/schema";
import { decisionKey } from "./compare-cells";
import type { StoredTiming } from "./timing-draft";

/** One candidate as the job page's table shows it. */
export type CandidateRowView = {
  id: string;
  name: string;
  /** Null once the candidate's data is deleted. */
  email: string | null;
  status: StatusKey;
  /** The date that matters for the status: when the link expires or expired, or when the interview was completed. */
  when: { text: string; at: number } | null;
  /** Null before the interview is completed, and for a blind second rater. */
  decision: StatusKey | null;
  lastActivity: number;
  /** Extra lines for the expanded row. */
  notes: string[];
  demo: boolean;
  scorecardFailed: boolean;
  askedToType: boolean;
  timeFactor: number;
  /** The link to the candidate page, with its button word; null for a deleted candidate. */
  view: { label: "Review" | "View progress" | "View details"; primary: boolean } | null;
  reopen: boolean;
  /** Present while nobody has used the invite. */
  edit: { canAdjust: boolean } | null;
  /** When the interview happens and the link's expiry, for an unused AI invite outside a staged job. */
  timing: StoredTiming | null;
};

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

const ms = (d: Date | null | undefined) => d?.getTime() ?? 0;

function statusDate(c: Candidate, status: InviteStatus, deleted: boolean): CandidateRowView["when"] {
  if (deleted && status !== "completed") return null;
  if (status === "invited") return { text: `Expires ${formatDay(c.tokenExpiresAt)}`, at: ms(c.tokenExpiresAt) };
  if (status === "expired") return { text: `Expired ${formatDay(c.tokenExpiresAt)}`, at: ms(c.tokenExpiresAt) };
  if (status === "completed") return { text: `Completed ${formatDay(c.completedAt)}`, at: ms(c.completedAt) };
  return null;
}

export function toCandidateRow(c: Candidate, { demo, blind, primary }: { demo: boolean; blind: boolean; primary: boolean }): CandidateRowView {
  const status = inviteStatus(c);
  const deleted = Boolean(c.deletedAt);
  const finished = status === "completed" && !deleted;
  const lost = status === "completed" && c.endedReason === "connection_lost";
  const unused = !deleted && !c.cancelledAt && (status === "invited" || status === "expired") && !c.startedAt;
  const decided = c.decision !== null && !blind;
  const notes = [
    c.kind === "meeting" && c.meetingProvider && !deleted
      ? `Human-led on ${MEETING_LABELS[c.meetingProvider]} · ${c.consentDeclinedAt ? "declined transcript use" : c.consentAt ? "agreed to transcript use" : "not agreed yet"}`
      : null,
    status === "completed" ? endNote(c) : null,
    `Invited ${formatDay(c.createdAt)}`,
  ].filter((n): n is string => Boolean(n));
  return {
    id: c.id,
    name: c.name,
    email: deleted ? null : c.email,
    status: deleted ? "deleted_candidate" : lost ? "connection_lost" : status,
    when: statusDate(c, status, deleted),
    decision: finished && !blind ? decisionKey(c.decision) : null,
    lastActivity: Math.max(ms(c.createdAt), ms(c.startedAt), ms(c.lastSeenAt), ms(c.completedAt), ms(c.decisionAt)),
    notes,
    demo: demo && !deleted,
    scorecardFailed: finished && c.reportStatus === "failed",
    askedToType: !deleted && status === "invited" && c.kind !== "meeting" && Boolean(c.adjustmentRequestedAt),
    timeFactor: c.timeFactor,
    view: deleted ? null : { label: status === "completed" && !decided ? "Review" : status === "started" ? "View progress" : "View details", primary },
    reopen: lost && c.kind !== "meeting" && !decided,
    edit: unused ? { canAdjust: c.kind !== "meeting" && status === "invited" } : null,
    timing:
      unused && c.kind === "ai" && status === "invited" && !c.applicationId
        ? { timing: c.timing, scheduledAt: c.scheduledAt?.getTime() ?? null, pickWindows: c.pickWindows ?? null, tokenExpiresAt: c.tokenExpiresAt.getTime() }
        : null,
  };
}
