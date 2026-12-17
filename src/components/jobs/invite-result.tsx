"use client";

import { plural } from "@/components/dashboard/words";
import { Button } from "@/components/ui/button";
import { Note } from "@/components/ui/note";
import { CreatedLink, type CreatedLinkData } from "./created-link";

export type InviteBatch = { done: number; total: number };

/** The step after "Create link": one explanation, each person's link with its own Copy button, then Invite more or Done. */
export function InviteResult({
  created,
  batch,
  uncopied,
  closeWarning,
  onCopied,
  onMore,
  onDone,
}: {
  created: CreatedLinkData[];
  batch: InviteBatch | null;
  uncopied: number;
  closeWarning: boolean;
  onCopied: (link: string) => void;
  onMore: () => void;
  onDone: () => void;
}) {
  const failed = batch ? batch.total - batch.done : 0;
  const byCalendar = created.every((c) => c.calendar?.ok);
  return (
    <section aria-labelledby="created-h" className="space-y-3">
      <h3 id="created-h" tabIndex={-1} className="text-title3 outline-none">
        {created.length === 1 ? "Link ready" : `${created.length} links ready`}
      </h3>
      <p className="text-body text-ink-2">
        {byCalendar
          ? "Each calendar invitation carries the person's link. Copy a link only if you also want to send it another way."
          : "This app does not email candidates. Copy each link and send it to that person yourself. A link is shown only once."}
      </p>
      {failed > 0 && (
        <Note tier="attention" role="alert">
          {plural(failed, "link")} could not be created. Choose “Invite more” to see why and try again.
        </Note>
      )}
      {closeWarning && uncopied > 0 && (
        <Note tier="attention" role="alert">
          You have not copied {uncopied === 1 ? "a link" : `${uncopied} links`} yet. Copy {uncopied === 1 ? "it" : "them"}, or close again to leave without {uncopied === 1 ? "it" : "them"}.
        </Note>
      )}
      <ul className="divide-y divide-rule">
        {created.map((c) => (
          <CreatedLink key={c.link} item={c} id={`link-${c.link.slice(-12)}`} onCopied={() => onCopied(c.link)} />
        ))}
      </ul>
      <div className="ui-dialog-sticky flex flex-wrap justify-end gap-3">
        <Button type="button" onClick={onMore}>
          Invite more
        </Button>
        <Button type="button" variant="primary" onClick={onDone}>
          Done
        </Button>
      </div>
    </section>
  );
}
