import { ComingUpList } from "@/components/dashboard/coming-up";
import { JobsTable } from "@/components/dashboard/jobs-table";
import { DailyChart, Figures, Funnel, PeriodLinks } from "@/components/dashboard/pipeline";
import { todayText } from "@/components/dashboard/words";
import { getInterrupted, getReviewQueue, type QueueItem } from "@/components/jobs/review-queue";
import { NeedsReviewList } from "@/components/jobs/review-queue-list";
import { EmptyState } from "@/components/ui/empty-state";
import { LinkButton } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { Disclosure, Section, Sheet } from "@/components/ui/sheet";
import { requireRecruiter } from "@/lib/auth";
import { EXPIRING_DAYS, loadComingUp, loadJobHealth, loadPipeline, parsePeriod } from "@/lib/dashboard/stats";
import { getDb } from "@/lib/db";
import { upcomingInterviews } from "@/lib/meetings/upcoming";
import { secondRatingQueue } from "@/lib/review/queue";
import { loadImportWaiting } from "@/lib/stages/rollup";

export const metadata = { title: "Dashboard" };

// The recruiter's first screen. It answers, top to bottom: what waits for me now, what happens next, is the pipeline
// moving (for a period the recruiter picks), and which job needs attention. No AI figure appears here.
export default async function Dashboard({ searchParams }: { searchParams: Promise<{ queue?: string; period?: string }> }) {
  const who = await requireRecruiter();
  const sp = await searchParams;
  const showAll = sp.queue === "all";
  const days = parsePeriod(sp.period);
  const db = await getDb();
  const now = new Date();
  const [jobHealth, reviewable, waitingRows, interrupted, second, pipeline, next, upcoming] = await Promise.all([
    loadJobHealth(db, now),
    getReviewQueue(),
    loadImportWaiting(db, now),
    getInterrupted(),
    secondRatingQueue(db, { email: who.email, userId: who.userId ?? null }),
    loadPipeline(db, now, days),
    // Three of each keeps the column level with the review queue beside it; the rest is counted under each list.
    loadComingUp(db, now, 3),
    upcomingInterviews(db, { now, limit: 100 }),
  ]);

  if (jobHealth.length === 0) return <FirstRun />;

  // Transcripts waiting to be imported, as queue rows. A stage session carries its stage label; a cancelled one is left out.
  const importWaiting: QueueItem[] = waitingRows.map((w) => ({
    candidateId: w.candidateId,
    name: w.name,
    email: w.email,
    jobId: w.jobId,
    jobTitle: w.jobTitle,
    kind: "meeting",
    provider: w.provider,
    mode: null,
    completedAt: w.consentAt,
    reportState: "pending",
    stage: w.stage,
  }));
  const liveJobs = jobHealth.filter((j) => !j.archived);
  const archivedJobs = jobHealth.filter((j) => j.archived);
  const comingUp = upcoming.length;
  const anything = reviewable.length + second.length + importWaiting.length + interrupted.length > 0;
  const nobodyInvited = jobHealth.every((j) => j.invited === 0);
  const firstJob = jobHealth.find((j) => j.published) ?? jobHealth[0]!;
  const summary = todayText(
    {
      toReview: reviewable.length,
      oldestWaitingAt: reviewable[0]?.completedAt ?? null,
      secondRatings: second.length,
      toImport: importWaiting.length,
      scheduledToday: next.today,
      expiring: next.expiringTotal,
      expiringDays: EXPIRING_DAYS,
    },
    now.getTime(),
  );

  return (
    <PageShell>
      <PageHeader title="Dashboard" subtitle={summary} action={<LinkButton href="/dashboard/jobs/new" variant="primary">New job</LinkButton>} />

      <div className="ui-split">
        <Sheet>
          <Section
            title={
              <>
                Needs your review <span className="num ml-1 font-medium text-ink-3">{reviewable.length}</span>
              </>
            }
            titleId="to-review"
          >
            {anything ? (
              <NeedsReviewList ready={reviewable} waiting={importWaiting} second={second} interrupted={interrupted} showAll={showAll} />
            ) : (
              <EmptyState title="Nothing is waiting for you.">When a candidate finishes, their interview appears here, oldest first.</EmptyState>
            )}
          </Section>
        </Sheet>
        <Sheet>
          <Section title="Coming up" titleId="coming-up">
            <ComingUpList data={next} allScheduled={comingUp} now={now.getTime()} />
          </Section>
        </Sheet>
      </div>

      <Sheet>
        <Section title="Pipeline" titleId="pipeline" action={nobodyInvited ? undefined : <PeriodLinks current={days} />}>
          {nobodyInvited ? (
            <EmptyState
              title="Nobody has been invited yet"
              action={<LinkButton href={`/dashboard/jobs/${firstJob.id}`}>{firstJob.published ? "Invite candidates" : "Publish the guide"}</LinkButton>}
            >
              {firstJob.published
                ? `${firstJob.title} is published. On its page, choose Invite to send each candidate a private link.`
                : `Publish the interview guide of ${firstJob.title}, then choose Invite to send each candidate a private link.`}{" "}
              Invites, finished interviews and decisions are counted here.
            </EmptyState>
          ) : (
            <>
              <p className="text-caption -mt-1 mb-6 text-ink-2">
                The last {days} days, today included, compared with the {days} days before.
              </p>
              <Figures p={pipeline} />
              <div className="mt-8 grid gap-x-12 gap-y-8 border-t border-rule pt-6 lg:grid-cols-[3fr_2fr]">
                <DailyChart p={pipeline} />
                <Funnel p={pipeline} />
              </div>
            </>
          )}
        </Section>
      </Sheet>

      <Sheet>
        <Section title="Jobs" titleId="jobs">
          {liveJobs.length > 0 ? <JobsTable jobs={liveJobs} now={now.getTime()} /> : <p className="text-body text-ink-2">Every job is archived.</p>}
          {archivedJobs.length > 0 && (
            <div className="mt-4">
              <Disclosure summary={<span className="text-callout">Archived jobs</span>} meta={<span className="num">{archivedJobs.length}</span>}>
                <JobsTable jobs={archivedJobs} now={now.getTime()} />
              </Disclosure>
            </div>
          )}
        </Section>
      </Sheet>
    </PageShell>
  );
}

/** Before the first job: the three steps that lead to the first interview, and the one action that starts them. */
function FirstRun() {
  const steps: [string, string][] = [
    ["Create a job", "Add the job title and description. You get an interview guide with questions and scoring to edit."],
    ["Publish the guide", "Check the questions and how answers are scored. Candidates can be invited once the guide is published."],
    ["Invite candidates", "Send each person a private link. When they finish, their interview waits here for your review."],
  ];
  return (
    <PageShell>
      <PageHeader title="Dashboard" subtitle="Your interviews, reviews and pipeline appear here once the first job is running." />
      <Sheet>
        <Section title="Set up your first interview" titleId="first-steps">
          <ol className="mt-2 grid gap-x-8 gap-y-6 md:grid-cols-3">
            {steps.map(([title, text], i) => (
              <li key={title} className="min-w-0">
                <p className="text-callout">
                  <span className="mr-2 text-ink-3 tabular-nums">{i + 1}</span>
                  {title}
                </p>
                <p className="text-body mt-1 max-w-prose text-ink-2">{text}</p>
              </li>
            ))}
          </ol>
          <div className="mt-8">
            <LinkButton href="/dashboard/jobs/new" variant="primary">
              Create the first job
            </LinkButton>
          </div>
        </Section>
      </Sheet>
    </PageShell>
  );
}
