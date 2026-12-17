import { EditInvite } from "@/components/jobs/edit-invite";
import { RegenerateLink } from "@/components/review/regenerate-link";
import { Sheet } from "@/components/ui/sheet";
import { formatDay } from "@/lib/format";

/**
 * What the candidate page says before there is anything to review. Nothing here asks for a decision: no transcript, no scorecard,
 * no Advance, Hold or Reject. The one thing a recruiter can do is get the link to the candidate, because a link is shown only once
 * and this app does not email it.
 */
export function NotStartedCard({
  state,
  meeting,
  madeAt,
  expiresAt,
  candidateId,
  edit,
}: {
  /** "invited": link made and still valid. "expired": link ran out. "started": opened, nothing said yet. */
  state: "invited" | "expired" | "started";
  meeting: boolean;
  madeAt: Date | null;
  expiresAt: Date;
  candidateId: string;
  /** Set while nobody has used the invite: the name and email can still change, and the invite can be withdrawn. */
  edit?: { name: string; email: string };
}) {
  const title = state === "started" ? "Interview just opened" : state === "expired" ? "Interview not started. The link expired." : "Interview not started yet";
  const body =
    state === "started"
      ? "The candidate has opened their link but nothing has been said yet. There is nothing to review."
      : meeting
        ? "The meeting transcript has not been imported yet. A scorecard and a decision are possible only after it is."
        : state === "expired"
          ? `The link expired on ${formatDay(expiresAt)} and the candidate never started. Get a new link to give them another chance.`
          : "The candidate has not opened their link, so there is no transcript, scorecard or decision to make yet. This page fills in once they finish.";
  return (
    <Sheet labelledBy="not-started">
      <h2 id="not-started" className="text-title3">
        {title}
      </h2>
      <p className="text-body mt-2 max-w-prose text-ink-2">{body}</p>
      {state !== "started" && (
        <>
          <p className="text-caption mt-3 text-ink-3">
            {state === "invited" && (
              <>
                {madeAt ? <>Link made {formatDay(madeAt)}. </> : null}It stays valid until {formatDay(expiresAt)}.{" "}
              </>
            )}
            This app does not email candidates: copy the link and send it to them yourself. A link is shown only once, so if you lost it, get a new one (the old one then stops working).
          </p>
          <div className="mt-3 flex flex-wrap items-start gap-3">
            <RegenerateLink candidateId={candidateId} />
            {edit && <EditInvite candidateId={candidateId} name={edit.name} email={edit.email} />}
          </div>
        </>
      )}
    </Sheet>
  );
}
