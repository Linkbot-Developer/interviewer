import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { LinkButton } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { Section, Sheet } from "@/components/ui/sheet";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { loadSettings } from "@/lib/settings";
import { activeCalendar, CALENDAR_LABELS } from "@/lib/meetings/calendar";
import { getLarkPerson } from "@/lib/meetings/lark-identity";
import { inspectUpcoming, upcomingInterviews, type Live, type UpcomingRow } from "@/lib/meetings/upcoming";
import type { Rsvp } from "@/lib/meetings/types";
import { awaitingPick, scheduledInterviews, type AgendaRow } from "@/lib/agenda";
import { activeFeed } from "@/lib/calendar-feed";
import { FeedControls } from "./feed-controls";
import { LocalWhen } from "./local-when";

const SOURCE_WORDS: Record<AgendaRow["source"], string> = {
  fixed: "AI interview at the time you set.",
  picked: "AI interview at the time the candidate picked.",
  meeting: "Meeting with an interviewer.",
  stage: "Stage window opens.",
};

export const metadata = { title: "Interviews coming up" };
export const dynamic = "force-dynamic";

const RSVP_WORD: Record<Rsvp, string> = { accepted: "accepted", declined: "declined", tentative: "maybe", pending: "has not answered" };

const LARK_NOTICES = new Map([
  ["connected", "Lark connected. Invitations you send now go on your calendar."],
  ["failed", "Lark did not connect. Try again, or ask whoever manages the Lark app."],
  ["unavailable", "Lark is not set up for this site yet."],
]);

/** The interview's day and clock times in the event's own time zone. */
function formatWindow(row: UpcomingRow, at: Date = row.startsAt, to: Date = row.endsAt) {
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

function InterviewItem({ row, live, mine, fallbackLabel }: { row: UpcomingRow; live: Live; mine: boolean; fallbackLabel: string }) {
  const whose = mine ? "your calendar" : row.organizerName ? `${row.organizerName}’s calendar` : "the shared calendar";
  return (
    <li className="py-4">
      <p className="text-body font-medium">
        <span className="num">{formatWindow(row)}</span>
      </p>
      {live.state === "moved" && <p className="text-sm text-ink-2">Now: <span className="num">{formatWindow(row, live.start, live.end)}</span></p>}
      <p className="mt-1 text-body">
        <Link href={`/dashboard/candidates/${row.candidateId}`} className="underline">
          {row.candidateName}
        </Link>
        <span className="text-ink-2">, </span>
        <Link href={`/dashboard/jobs/${row.jobId}`} className="text-ink-2 underline">
          {row.jobTitle}
        </Link>
      </p>
      <p className="mt-1 text-sm text-ink-2">
        On {whose}. <Answers live={live} label={CALENDAR_LABELS[row.provider] ?? fallbackLabel} />
      </p>
    </li>
  );
}

export default async function InterviewsPage({ searchParams }: { searchParams: Promise<{ show?: string; lark?: string }> }) {
  const who = await requireRecruiter();
  const sp = await searchParams;
  const db = await getDb();
  const cfg = await loadSettings(db, "calendarProvider");
  const provider = activeCalendar(cfg?.calendarProvider);
  const person = provider === "lark" ? await getLarkPerson() : null;
  const myRef = person ? `lark:${person.id}` : null;
  const [agenda, waiting, feed] = await Promise.all([scheduledInterviews(db), awaitingPick(db), activeFeed(db, who.email)]);
  const all = await upcomingInterviews(db);
  const mineOnly = Boolean(person) && sp.show !== "all";
  const rows = mineOnly ? all.filter((r) => r.organizerRef === myRef) : all;
  const live = await inspectUpcoming(rows);
  const label = provider ? CALENDAR_LABELS[provider] : "the calendar";
  const notice = LARK_NOTICES.get(sp.lark ?? "") ?? null;

  return (
    <PageShell width="wide">
      <PageHeader
        title="Interviews coming up"
        back={{ href: "/dashboard", label: "Review" }}
        subtitle="Every interview with a time, across all jobs: set by you, picked by the candidate, a meeting or a stage window. Any-time interviews have no time, so they are not listed."
      />
      {notice && (
        <p role="status" className="mb-4 text-body text-ink-2">
          {notice}
        </p>
      )}
      <Sheet>
        <Section title="Scheduled" titleId="agenda">
          {agenda.length === 0 ? (
            <EmptyState title="No interviews have a time yet.">Give an invite a set time, or let the candidate pick one, and it shows up here.</EmptyState>
          ) : (
            <ul className="divide-y divide-rule">
              {agenda.map((r) => (
                <li key={r.candidateId} className="py-4">
                  <p className="text-body font-medium">
                    <LocalWhen start={r.start.getTime()} end={r.end.getTime()} />
                  </p>
                  <p className="mt-1 text-body">
                    <Link href={`/dashboard/candidates/${r.candidateId}`} className="underline">
                      {r.candidateName}
                    </Link>
                    <span className="text-ink-2">, </span>
                    <Link href={`/dashboard/jobs/${r.jobId}`} className="text-ink-2 underline">
                      {r.jobTitle}
                    </Link>
                  </p>
                  <p className="mt-1 text-sm text-ink-2">{SOURCE_WORDS[r.source]}</p>
                </li>
              ))}
            </ul>
          )}
        </Section>
        {waiting.length > 0 && (
          <Section title="Waiting for the candidate to pick a time" titleId="awaiting-pick">
            <ul className="divide-y divide-rule">
              {waiting.map((r) => (
                <li key={r.candidateId} className="py-3 text-body">
                  <Link href={`/dashboard/candidates/${r.candidateId}`} className="underline">
                    {r.candidateName}
                  </Link>
                  <span className="text-ink-2">
                    , {r.jobTitle}. Link works until <span className="num">{r.expiresAt.toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" })}</span>.
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        )}
        <Section title="Your calendar feed" titleId="feed">
          <FeedControls activeSince={feed ? feed.createdAt.toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" }) : null} />
        </Section>
      </Sheet>
      {(provider || all.length > 0) && (
      <Sheet>
        <Section title={mineOnly ? `Calendar invitations: yours, ${person!.name}` : "Calendar invitations"} titleId="coming-up">
          <p className="mb-4 text-sm text-ink-2">Meetings invited through {label}. Answers and moves are read from the calendar when this page opens.</p>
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
              {rows.map((r) => (
                <InterviewItem key={r.id} row={r} live={live.get(r.id) ?? { state: "unknown" }} mine={myRef !== null && r.organizerRef === myRef} fallbackLabel={label} />
              ))}
            </ul>
          )}
        </Section>
      </Sheet>
      )}
    </PageShell>
  );
}
