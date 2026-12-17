import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { EXPIRING_DAYS, type ComingUp } from "@/lib/dashboard/stats";
import { whenText } from "./words";

/** A row that opens the candidate: name and job on the left, the time on the right. It never stacks: the time is short. */
function Row({ href, name, job, when }: { href: string; name: string; job: string; when: string }) {
  return (
    <li>
      <Link href={href} className="ui-row">
        <span className="min-w-0">
          <span className="text-body block truncate font-medium">{name}</span>
          <span className="text-caption block truncate text-ink-2">{job}</span>
        </span>
        <span className="ui-row-meta">
          <span className="text-caption text-ink-2 tabular-nums">{when}</span>
          <Icon name="chev" size={16} className="ui-row-chev -rotate-90" />
        </span>
      </Link>
    </li>
  );
}

function Group({ title, caption, empty, footer, children }: { title: string; caption: string; empty: string | null; footer?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <h3 className="text-callout">{title}</h3>
      <p className="text-caption text-ink-2">{caption}</p>
      {empty ? <p className="text-body mt-3 text-ink-2">{empty}</p> : <ul className="ui-divide mt-2">{children}</ul>}
      {footer && <div className="mt-2">{footer}</div>}
    </div>
  );
}

const moreText = (n: number, one: string, many: string, rest: string) => (n > 0 ? `${n === 1 ? one : `${n} ${many}`} ${rest}` : null);

/**
 * What happens next without anyone acting: interviews with a time in the next 7 days, and unused links about to stop
 * working (a reminder or a new link may save them). `allScheduled` counts the calendar invitations on the interviews page.
 */
export function ComingUpList({ data, allScheduled, now }: { data: ComingUp; allScheduled: number; now: number }) {
  const moreScheduled = moreText(data.scheduledTotal - data.scheduled.length, "1 more interview is", "more interviews are", "scheduled in the next 7 days.");
  const moreExpiring = moreText(data.expiringTotal - data.expiring.length, "1 more link runs", "more links run", `out in the next ${EXPIRING_DAYS} days.`);
  return (
    <div className="grid gap-8">
      <Group
        title="Scheduled interviews"
        caption="The next 7 days."
        empty={data.scheduled.length === 0 ? "Nothing is scheduled in the next 7 days." : null}
        footer={
          (moreScheduled || allScheduled > 0) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {moreScheduled && <p className="text-caption text-ink-2">{moreScheduled}</p>}
              {allScheduled > 0 && (
                <Link href="/dashboard/interviews" className="ui-btn ui-btn-quiet ui-btn-sm -ml-3">
                  Interviews coming up
                </Link>
              )}
            </div>
          )
        }
      >
        {data.scheduled.map((s) => (
          <Row key={s.candidateId} href={`/dashboard/candidates/${s.candidateId}`} name={s.name} job={s.jobTitle} when={whenText(s.startsAt, now)} />
        ))}
      </Group>
      <Group
        title="Links running out"
        caption={`Not used yet. They stop working in the next ${EXPIRING_DAYS} days.`}
        empty={data.expiring.length === 0 ? `No unused link runs out in the next ${EXPIRING_DAYS} days.` : null}
        footer={moreExpiring && <p className="text-caption text-ink-2">{moreExpiring}</p>}
      >
        {data.expiring.map((e) => (
          <Row key={e.candidateId} href={`/dashboard/candidates/${e.candidateId}`} name={e.name} job={e.jobTitle} when={whenText(e.expiresAt, now)} />
        ))}
      </Group>
    </div>
  );
}
