import Link from "next/link";
import { notFound } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { duplicateJob, unpublishJob } from "@/app/dashboard/actions";
import { GuideEditor } from "@/components/guide-editor";
import { CandidateList, needsYou, orderPeople } from "@/components/jobs/candidate-list";
import { blindDecisionIds } from "@/components/jobs/blind-ids";
import { InviteDialog } from "@/components/jobs/invite-dialog";
import { JobDetailsForm } from "@/components/jobs/job-details-form";
import { JobLifecycle } from "@/components/jobs/job-lifecycle";
import { editableDetails, type JobDetails } from "@/lib/job-input";
import { ReviewModeSetting } from "@/components/jobs/review-mode-setting";
import { RecordingStatus } from "@/components/jobs/recording-status";
import { recordingReadiness } from "@/lib/recording/availability";
import { FormatSetting } from "@/components/jobs/stages/format-setting";
import { PipelineList } from "@/components/jobs/stages/pipeline-list";
import { loadJobPeople } from "@/lib/stages/rollup";
import { hasStages, jobStageMode, jobStages } from "@/components/jobs/stages/stage-plan";
import { FocusNotice } from "@/components/shell/focus-notice";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { Disclosure, Section, Sheet } from "@/components/ui/sheet";
import { requireRecruiter } from "@/lib/auth";
import { languageLabel } from "@/lib/branding";
import { comparison } from "@/lib/comparison";
import { getDb } from "@/lib/db";
import { candidates, jobs, settings } from "@/lib/db/schema";
import { activeCalendar, CALENDAR_LABELS } from "@/lib/meetings/calendar";
import { getLarkPerson } from "@/lib/meetings/lark-identity";
import { MEETING_LABELS } from "@/lib/meetings/import";
import { TRANSCRIPT_SOURCES } from "@/lib/meetings/transcripts";
import { ROUND_LABELS, UNSCORED_ROUNDS, questionPlan, type Round } from "@/lib/guide/schema";

export const metadata = { title: "Job" };

/** How the interview treats one question, for the read-only guide: core or optional, must-ask, its time. */
function questionTag(round: Round, index: number): string {
  const q = questionPlan(round)[index]!;
  const parts = [q.core ? "Core" : "Optional"];
  if (q.mustAsk) parts.push("must-ask");
  parts.push(`${q.budgetSeconds} s`);
  return parts.join(" · ");
}

export default async function JobPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ published?: string; show?: string }>;
}) {
  const who = await requireRecruiter();
  const { id } = await params;
  const query = await searchParams;
  const justPublished = query.published === "1";
  const db = await getDb();
  const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
  if (!job) notFound();
  const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
  const calendar = activeCalendar(cfg?.calendarProvider);
  // With Lark, invitations go on the calendar of whoever signed in to Lark on this device.
  const calendarPerson = calendar === "lark" ? { name: (await getLarkPerson())?.name ?? null, connectHref: `/api/lark/connect?next=${encodeURIComponent(`/dashboard/jobs/${id}`)}` } : null;
  const meetingProviders = (cfg?.transcriptProviders ?? []).map((p) => ({ id: p, label: MEETING_LABELS[p], refHint: TRANSCRIPT_SOURCES[p].refHint }));
  const people = await db.select().from(candidates).where(eq(candidates.jobId, id)).orderBy(desc(candidates.createdAt));
  // Which scorecards came from demo scoring. Read through the comparison loader, without a viewer: no AI figure
  // is rendered on this page, and nothing is recorded as shown.
  const { rows } = people.length ? await comparison(db, job) : { rows: [] };
  const demoIds = new Set(rows.filter((r) => r.heuristic).map((r) => r.candidate.id));
  // A blind second rater must not learn the decision from this list.
  const blindIds = await blindDecisionIds(db, people, { email: who.email, userId: who.userId ?? null });
  const published = job.status === "published";
  const archived = Boolean(job.archivedAt);
  const details = { title: job.title, description: job.description, seniority: job.seniority as JobDetails["seniority"], lengthMinutes: job.lengthMinutes, language: job.language };
  // One row per person. A multi-stage application is one pipeline row; every other session is its own plain row, listed as before.
  // A job with no multi-stage application has no pipeline rows, so its list is exactly today's.
  const loaded = await loadJobPeople(db, id, { email: who.email, userId: who.userId ?? null });
  const pipeline = loaded.staged;
  const staged = pipeline.length > 0;
  const plainIds = new Set(loaded.plain);
  const everyone = staged ? people.filter((p) => plainIds.has(p.id)) : people;
  // Who waits longest comes first; "Needs you" narrows to them. Everyone else follows, newest first.
  const waitingN = everyone.filter((c) => needsYou(c, blindIds.has(c.id))).length;
  const onlyYou = query.show === "you" && waitingN > 0;
  const ordered = orderPeople(everyone, blindIds);
  const listed = onlyYou ? ordered.slice(0, waitingN) : ordered;
  const headCount = staged ? pipeline.length + listed.length : people.length;
  const stageJob = hasStages(job) ? { mode: jobStageMode(job), stages: jobStages(job)! } : undefined;
  const recording = recordingReadiness();
  const inviteWhat = "Creates an interview link for each person. Nothing is emailed: copy the link and send it yourself. Under When, choose any time, a set time, or windows the candidate picks from; once there is a time, the link lets the candidate add it to Google Calendar, Apple Calendar or Outlook.";

  return (
    <PageShell width="wide">
      {justPublished && published && (
        <FocusNotice className="ui-note">
          <Icon name="check" size={20} />
          <span>Guide published and locked. Use “Invite” to create interview links.</span>
        </FocusNotice>
      )}
      <PageHeader
        title={job.title}
        back={{ href: "/dashboard", label: "Dashboard" }}
        subtitle={
          published ? (
            <>
              {archived && "Archived, closed to new candidates · "}
              {job.seniority} · {job.lengthMinutes} min · {languageLabel(job.language)}
              {people.length > 0 && (
                <>
                  {" · "}
                  <Link href={`/dashboard/jobs/${job.id}/compare`} className="text-accent-ink underline underline-offset-4">
                    Compare candidates
                  </Link>
                </>
              )}
            </>
          ) : (
            archived ? "Archived draft." : "Draft. Candidates cannot be invited until you publish."
          )
        }
        action={published && !archived ? <InviteDialog jobId={job.id} description={inviteWhat} calendarLabel={calendar ? CALENDAR_LABELS[calendar] : null} calendarPerson={calendarPerson} meetingProviders={meetingProviders} stageJob={stageJob} /> : undefined}
      />

      {/* Not hidden in Job settings: until it is fixed, nobody invited to this job is recorded. */}
      {published && !recording.ready && (
        <div className="mb-6">
          <RecordingStatus {...recording} />
        </div>
      )}
      {published ? (
        <Sheet>
          <Section
            title={
              <>
                Candidates <span className="num ml-1 font-medium text-ink-3">{headCount}</span>
              </>
            }
            titleId="candidates-h"
          >
            {staged && <PipelineList rows={pipeline} />}
            {people.length === 0 ? (
              <EmptyState title="No candidates yet.">
                {archived ? "This job is archived. Restore it under Job settings to invite candidates." : "Use “Invite” to create the first link."}
              </EmptyState>
            ) : (
              listed.length > 0 && (
                <div className={staged ? "mt-6" : undefined}>
                  {everyone.length > 1 && waitingN > 0 && (
                    <nav aria-label="Show" className="mb-4 flex flex-wrap gap-2">
                      <Link href={`/dashboard/jobs/${job.id}#candidates-h`} aria-current={onlyYou ? undefined : "page"} className={`ui-btn ui-btn-sm ${onlyYou ? "ui-btn-quiet" : ""}`}>
                        Everyone
                      </Link>
                      <Link href={`/dashboard/jobs/${job.id}?show=you#candidates-h`} aria-current={onlyYou ? "page" : undefined} className={`ui-btn ui-btn-sm ${onlyYou ? "" : "ui-btn-quiet"}`}>
                        Needs you <span className="num">({waitingN})</span>
                      </Link>
                    </nav>
                  )}
                  <CandidateList people={listed} demoIds={demoIds} blindIds={blindIds} />
                </div>
              )
            )}
          </Section>

          <Section>
            <Disclosure
              summary={
                <span id="guide-h" className="text-callout">
                  Interview guide
                </span>
              }
              meta={`${job.guide.rounds.length} rounds · ${job.lengthMinutes} min`}
            >
              <p className="text-caption max-w-prose text-ink-2">
                Locked while candidates are interviewed against it, so everyone is assessed on the same rubric. To correct it, use “Duplicate job” under Job settings and invite new candidates to the copy.
              </p>
              {people.length === 0 && (
                <form action={unpublishJob.bind(null, job.id)} className="mt-3">
                  <Button size="sm">Revert to draft to edit</Button>
                </form>
              )}
              <ol className="mt-3 ui-divide">
                {job.guide.rounds.map((round, i) => (
                  <li key={round.id}>
                    <Disclosure
                      summary={
                        <span className="flex items-baseline gap-3">
                          <span className="num text-ink-3">{i + 1}</span>
                          <span className="min-w-0 break-words">{round.title}</span>
                        </span>
                      }
                      meta={
                        <span className="hidden sm:inline">
                          {ROUND_LABELS[round.type]} · {round.minutes} min
                        </span>
                      }
                    >
                      <p className="text-caption text-ink-2">{round.goal}</p>
                      <ul className="mt-2 list-disc space-y-2 pl-6">
                        {round.questions.map((q, k) => (
                          <li key={q + k}>
                            {q}
                            {!UNSCORED_ROUNDS.includes(round.type) && <span className="text-caption ml-2 text-ink-3">{questionTag(round, k)}</span>}
                          </li>
                        ))}
                      </ul>
                      {round.competencies.map((c) => (
                        <div key={c.id} className="mt-3 border-t border-rule pt-3">
                          <p className="font-semibold">
                            {c.name} <span className="font-normal text-ink-3">· weight {c.weight}</span>
                          </p>
                          <p className="text-ink-2">{c.description}</p>
                          <p className="text-caption mt-1 text-ink-2">
                            <strong>1:</strong> {c.rubric.low} <strong>3:</strong> {c.rubric.mid} <strong>5:</strong> {c.rubric.high}
                          </p>
                        </div>
                      ))}
                    </Disclosure>
                  </li>
                ))}
              </ol>
            </Disclosure>
          </Section>

          <Section>
            <Disclosure summary={<span id="settings-h" className="text-callout">Job settings</span>} meta={<span className="hidden min-[480px]:inline">{`Details, ${hasStages(job) ? "format, " : ""}${who.role === "admin" ? "duplicate, review mode" : "duplicate"}${recording.ready ? ", recording" : ""}, archive`}</span>}>
              <div className="flex flex-col gap-6 pt-2">
                <div>
                  <h2 id="details-h" className="text-callout mb-3">
                    Job details
                  </h2>
                  <JobDetailsForm jobId={job.id} details={details} editable={editableDetails(job)} />
                </div>
                {/* Only a job with stages has a format to choose; a combined job's settings are exactly as before. */}
                {hasStages(job) && (
                  <div>
                    <h2 id="format-h" className="text-callout mb-3">
                      Interview format
                    </h2>
                    <FormatSetting jobId={job.id} mode={jobStageMode(job)} stages={jobStages(job)} />
                  </div>
                )}
                <div>
                  <form action={duplicateJob.bind(null, job.id)}>
                    <Button>Duplicate job</Button>
                  </form>
                  <p className="text-caption mt-2 text-ink-2">Makes a draft copy with the same guide, for changes you cannot make to a published one.</p>
                </div>
                {who.role === "admin" && (
                  <div>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                      <h2 id="mode-h" className="text-callout">
                        Review mode
                      </h2>
                      <a href="/api/review/agreement" className="text-accent-ink text-caption underline underline-offset-4">
                        Agreement report
                      </a>
                    </div>
                    <ReviewModeSetting jobId={job.id} mode={job.reviewMode} />
                  </div>
                )}
                {recording.ready && (
                  <div>
                    <h2 id="recording-h" className="text-callout mb-3">
                      Interview recording
                    </h2>
                    <RecordingStatus {...recording} />
                  </div>
                )}
                <div>
                  <h2 id="lifecycle-h" className="text-callout mb-3">
                    {people.length === 0 ? "Archive or delete" : "Archive"}
                  </h2>
                  <JobLifecycle jobId={job.id} archived={archived} deletable={people.length === 0} />
                </div>
              </div>
            </Disclosure>
          </Section>
        </Sheet>
      ) : (
        <Sheet>
          {job.guideSource === "template" && (
            <div className="mb-6">
              <Note tier="attention">This guide is a generic template, not written from the job description by an AI model. Edit the questions and rubrics before publishing.</Note>
            </div>
          )}
          <Section title="Interview guide" titleId="guide-edit-h">
            <p className="text-caption mb-4 max-w-prose text-ink-2">Edit rounds, questions, competencies and weights. Publishing locks the guide and lets you invite candidates.</p>
            <GuideEditor jobId={job.id} initial={job.guide} lengthMinutes={job.lengthMinutes} stageMode={jobStageMode(job)} initialStages={jobStages(job)} />
          </Section>
          <Section>
            <Disclosure summary={<span id="details-h" className="text-callout">Job details</span>} meta={<span className="hidden min-[480px]:inline">Title, description, length, archive, delete</span>}>
              <div className="flex flex-col gap-8 pt-2">
                <JobDetailsForm jobId={job.id} details={details} editable={editableDetails(job)} />
                <JobLifecycle jobId={job.id} archived={archived} deletable={people.length === 0} />
              </div>
            </Disclosure>
          </Section>
        </Sheet>
      )}
    </PageShell>
  );
}
