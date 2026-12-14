import Link from "next/link";
import { eq } from "drizzle-orm";
import { EmptyState } from "@/components/ui/empty-state";
import { LinkButton } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { Section, Sheet } from "@/components/ui/sheet";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { settings } from "@/lib/db/schema";
import { activeCalendar, CALENDAR_LABELS } from "@/lib/meetings/calendar";
import { getLarkPerson } from "@/lib/meetings/lark-identity";
import { inspectUpcoming, upcomingInterviews, type Live, type UpcomingRow } from "@/lib/meetings/upcoming";
import type { Rsvp } from "@/lib/meetings/types";

export const metadata = { title: "Interviews coming up" };
// Answers come from the calendar each time the page opens, so nothing here may be cached.
export const dynamic = "force-dynamic";

const RSVP_WORD: Record<Rsvp, string> = { accepted: "accepted", declined: "declined", tentative: "maybe", pending: "has not answered" };

function when(row: UpcomingRow, at: Date = row.startsAt, to: Date = row.endsAt) {
  const zone = row.timeZone || "UTC";
  try {
    const day = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short" }).format(at);
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return `${day}, ${clock.format(at)} to ${clock.format(to)} (${zone})`;
  } catch {
    return at.toISOString();
  }
}

function Answers({ live, label }: { live: Live; label: string }) {
  if (live.state === "unknown") return <span className="text-ink-3">{label} has not been asked.</span>;
  if (live.state === "gone")
    return (
      <span className="text-ink">
        <strong className="font-medium">Removed in {label}.</strong> The candidate&rsquo;s link still works; tell them the new time yourself.
      </span>
    );
  return (
    <span className="text-ink-2">
      {live.state === "moved" && <strong className="mr-2 font-medium text-ink">Moved in {label} to a different time.</strong>}
      {live.candidate ? <>Candidate {RSVP_WORD[live.candidate]}.</> : <>Candidate answer not reported.</>}{" "}
      {live.recruiter ? <>Recruiter {RSVP_WORD[live.recruiter]}.</> : null}
    </span>
  );
}

export default async function InterviewsPage({ searchParams }: { searchParams: Promise<{ show?: string; lark?: string }> }) {
  await requireRecruiter();
  const sp = await searchParams;
  const db = await getDb();
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const provider = activeCalendar(cfg?.calendarProvider);
  const person = provider === "lark" ? await getLarkPerson() : null;
  const all = await upcomingInterviews(db);
  // With Lark connected, the list starts as the person's own invitations; "everyone" is one click away.
  const mineOnly = Boolean(person) && sp.show !== "all";
  const rows = mineOnly ? all.filter((r) => r.organizerRef === `lark:${person!.id}`) : all;
  const live = await inspectUpcoming(rows);
  const label = provider ? CALENDAR_LABELS[provider] : "the calendar";
  const notice =
    sp.lark === "connected" ? "Lark connected. Invitations you send now go on your calendar."
    : sp.lark === "failed" ? "Lark did not connect. Try again, or ask whoever manages the Lark app."
    : sp.lark === "unavailable" ? "Lark is not set up for this site yet."
    : null;

  return (
    <PageShell width="wide">
      <PageHeader
        title="Interviews coming up"
        back={{ href: "/dashboard", label: "Review" }}
        subtitle="Scheduled by calendar invitation. Answers and moves are read from the calendar when this page opens, so a change made there shows here the next time you look."
      />
      {notice && (
        <p role="status" className="mb-4 text-body text-ink-2">
          {notice}
        </p>
      )}
      <Sheet>
        <Section title={mineOnly ? `Yours, ${person!.name}` : "Everyone"} titleId="coming-up">
          {provider === "lark" && !person && (
            <div className="mb-5 text-body text-ink-2">
              <p>This login may be used by several people, so Lark does not know which of you is here.</p>
              <div className="mt-3">
                <LinkButton plain href="/api/lark/connect?next=/dashboard/interviews" variant="primary">
                  Connect your Lark account
                </LinkButton>
              </div>
            </div>
          )}
          {person && (
            <p className="mb-4 text-sm text-ink-2">
              <Link href={mineOnly ? "/dashboard/interviews?show=all" : "/dashboard/interviews"} className="underline">
                {mineOnly ? "Show everyone's interviews" : "Show only mine"}
              </Link>
            </p>
          )}
          {rows.length === 0 ? (
            <EmptyState title={mineOnly ? "None of your interviews are scheduled." : "No interviews are scheduled."}>
              When you invite someone with a calendar invitation, the time shows up here with their answer.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-rule">
              {rows.map((r) => {
                const l = live.get(r.id) ?? ({ state: "unknown" } as Live);
                const mine = Boolean(person) && r.organizerRef === `lark:${person!.id}`;
                const whose = mine ? "your calendar" : r.organizerName ? `${r.organizerName}\u2019s calendar` : "the shared calendar";
                return (
                  <li key={r.id} className="py-4">
                    <p className="text-body font-medium">
                      <span className="num">{when(r)}</span>
                    </p>
                    {l.state === "moved" && <p className="text-sm text-ink-2">Now: <span className="num">{when(r, l.start, l.end)}</span></p>}
                    <p className="mt-1 text-body">
                      <Link href={`/dashboard/candidates/${r.candidateId}`} className="underline">
                        {r.candidateName}
                      </Link>
                      <span className="text-ink-2">, </span>
                      <Link href={`/dashboard/jobs/${r.jobId}`} className="text-ink-2 underline">
                        {r.jobTitle}
                      </Link>
                    </p>
                    <p className="mt-1 text-sm text-ink-2">
                      On {whose}. <Answers live={l} label={CALENDAR_LABELS[r.provider] ?? label} />
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </Sheet>
    </PageShell>
  );
}
