import { desc } from "drizzle-orm";
import { JobList, type JobStats } from "@/components/jobs/job-list";
import { getInterrupted, getReviewQueue, type QueueItem } from "@/components/jobs/review-queue";
import { NeedsReviewList } from "@/components/jobs/review-queue-list";
import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { LinkButton } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { Disclosure, Section, Sheet } from "@/components/ui/sheet";
import { requireRecruiter } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { upcomingInterviews } from "@/lib/meetings/upcoming";
import { secondRatingQueue } from "@/lib/review/queue";
import { loadImportWaiting, loadJobCounts } from "@/lib/stages/rollup";

export const metadata = { title: "Review" };

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ queue?: string }> }) {
  const who = await requireRecruiter();
  const showAll = (await searchParams).queue === "all";
  const db = await getDb();
  const [allJobs, reviewable, waitingRows, interrupted, second] = await Promise.all([
    db.select().from(jobs).orderBy(desc(jobs.createdAt)),
    getReviewQueue(),
    loadImportWaiting(db),
    getInterrupted(),
    secondRatingQueue(db, { email: who.email, userId: who.userId ?? null }),
  ]);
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
  // Counts people (distinct applications), not sessions: a person in three stages is one invited.
  const byJob = await loadJobCounts(db);
  const toReviewByJob = new Map<string, number>();
  for (const q of reviewable) toReviewByJob.set(q.jobId, (toReviewByJob.get(q.jobId) ?? 0) + 1);
  const stats: JobStats[] = allJobs.map((j) => ({
    id: j.id,
    title: j.title,
    seniority: j.seniority,
    lengthMinutes: j.lengthMinutes,
    published: j.status === "published",
    createdAt: j.createdAt,
    invited: byJob.get(j.id)?.invited ?? 0,
    completed: byJob.get(j.id)?.completed ?? 0,
    toReview: toReviewByJob.get(j.id) ?? 0,
  }));

  // Archived jobs are closed to new candidates; they stay reachable, one level down.
  const archivedIds = new Set(allJobs.filter((j) => j.archivedAt).map((j) => j.id));
  const liveJobs = stats.filter((s) => !archivedIds.has(s.id));
  const archivedJobs = stats.filter((s) => archivedIds.has(s.id));

  // One list for everything that needs a person. The heading's count is the ready-to-review interviews only;
  // second ratings, transcripts to import and interrupted interviews are rows after them, not part of the count.
  const comingUp = (await upcomingInterviews(db, { limit: 100 })).length;
  const anything = reviewable.length + second.length + importWaiting.length + interrupted.length > 0;

  return (
    <PageShell width="wide">
      <PageHeader
        title="Review"
        subtitle={comingUp > 0 ? <Link href="/dashboard/interviews" className="underline">{comingUp === 1 ? "1 interview coming up" : `${comingUp} interviews coming up`}</Link> : undefined}
        action={allJobs.length > 0 ? <LinkButton href="/dashboard/jobs/new" variant="primary">New job</LinkButton> : undefined}
      />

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
            <EmptyState title="Nothing is waiting for you.">When a candidate finishes, their scorecard and transcript appear here, oldest first.</EmptyState>
          )}
        </Section>
        </Sheet>
        <Sheet>
        <Section title="Jobs" titleId="jobs">
          {allJobs.length === 0 ? (
            <EmptyState title="No jobs yet" action={<LinkButton href="/dashboard/jobs/new" variant="primary">Create the first job</LinkButton>}>
              Add a job title and description. You get an interview guide to edit, then private links to send to candidates.
            </EmptyState>
          ) : (
            <>
              {liveJobs.length > 0 ? <JobList jobs={liveJobs} /> : <p className="text-body text-ink-2">Every job is archived.</p>}
              {archivedJobs.length > 0 && (
                <div className="mt-4">
                  <Disclosure summary={<span className="text-callout">Archived jobs</span>} meta={<span className="num">{archivedJobs.length}</span>}>
                    <JobList jobs={archivedJobs} />
                  </Disclosure>
                </div>
              )}
            </>
          )}
        </Section>
        </Sheet>
      </div>
    </PageShell>
  );
}
