import Link from "next/link";
import { notFound } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { GuideEditor } from "@/components/guide-editor";
import { CandidateList, needsYou, orderPeople } from "@/components/jobs/candidate-list";
import { blindDecisionIds } from "@/components/jobs/blind-ids";
import { InviteDialog } from "@/components/jobs/invite-dialog";
import { JobDetailsForm } from "@/components/jobs/job-details-form";
import { JobLifecycle } from "@/components/jobs/job-lifecycle";
import { editableDetails, jobDetails } from "@/lib/job-input";
import { RecordingStatus } from "@/components/jobs/recording-status";
import { recordingReadiness } from "@/lib/recording/availability";
import { PipelineList } from "@/components/jobs/stages/pipeline-list";
import { loadJobPeople } from "@/lib/stages/rollup";
import { hasStages, jobStageMode, jobStages } from "@/components/jobs/stages/stage-plan";
import { FocusNotice } from "@/components/shell/focus-notice";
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
import { JobSettings } from "./job-settings";
import { PublishedGuide } from "./published-guide";

export const metadata = { title: "Job" };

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
  const calendarPerson = calendar === "lark" ? { name: (await getLarkPerson())?.name ?? null, connectHref: `/api/lark/connect?next=${encodeURIComponent(`/dashboard/jobs/${id}`)}` } : null;
  const meetingProviders = (cfg?.transcriptProviders ?? []).map((p) => ({ id: p, label: MEETING_LABELS[p], refHint: TRANSCRIPT_SOURCES[p].refHint }));
  const people = await db.select().from(candidates).where(eq(candidates.jobId, id)).orderBy(desc(candidates.createdAt));
  const { rows } = people.length ? await comparison(db, job) : { rows: [] };
  const demoIds = new Set(rows.filter((r) => r.heuristic).map((r) => r.candidate.id));
  const viewer = { email: who.email, userId: who.userId ?? null };
  const blindIds = await blindDecisionIds(db, people, viewer);
  const published = job.status === "published";
  const archived = Boolean(job.archivedAt);
  const loaded = await loadJobPeople(db, id, viewer);
  const pipeline = loaded.staged;
  const staged = pipeline.length > 0;
  const plainIds = new Set(loaded.plain);
  const everyone = staged ? people.filter((p) => plainIds.has(p.id)) : people;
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
          <PublishedGuide job={job} revertable={people.length === 0} />
          <JobSettings job={job} isAdmin={who.role === "admin"} recording={recording} deletable={people.length === 0} />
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
                <JobDetailsForm jobId={job.id} details={jobDetails(job)} editable={editableDetails(job)} />
                <JobLifecycle jobId={job.id} archived={archived} deletable={people.length === 0} />
              </div>
            </Disclosure>
          </Section>
        </Sheet>
      )}
    </PageShell>
  );
}
