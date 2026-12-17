import { duplicateJob } from "@/app/dashboard/guide-actions";
import { JobDetailsForm } from "@/components/jobs/job-details-form";
import { JobLifecycle } from "@/components/jobs/job-lifecycle";
import { RecordingStatus } from "@/components/jobs/recording-status";
import { ReviewModeSetting } from "@/components/jobs/review-mode-setting";
import { FormatSetting } from "@/components/jobs/stages/format-setting";
import { hasStages, jobStageMode, jobStages } from "@/components/jobs/stages/stage-plan";
import { Button } from "@/components/ui/button";
import { Disclosure, Section } from "@/components/ui/sheet";
import type { Job } from "@/lib/db/schema";
import { editableDetails, jobDetails } from "@/lib/job-input";
import type { recordingReadiness } from "@/lib/recording/availability";

export function JobSettings({ job, isAdmin, recording, deletable }: { job: Job; isAdmin: boolean; recording: ReturnType<typeof recordingReadiness>; deletable: boolean }) {
  const staged = hasStages(job);
  return (
    <Section>
      <Disclosure summary={<span id="settings-h" className="text-callout">Job settings</span>} meta={<span className="hidden min-[480px]:inline">{`Details, ${staged ? "format, " : ""}${isAdmin ? "duplicate, review mode" : "duplicate"}${recording.ready ? ", recording" : ""}, archive`}</span>}>
        <div className="flex flex-col gap-6 pt-2">
          <div>
            <h2 id="details-h" className="text-callout mb-3">
              Job details
            </h2>
            <JobDetailsForm jobId={job.id} details={jobDetails(job)} editable={editableDetails(job)} />
          </div>
          {staged && (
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
          {isAdmin && (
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
              {deletable ? "Archive or delete" : "Archive"}
            </h2>
            <JobLifecycle jobId={job.id} archived={Boolean(job.archivedAt)} deletable={deletable} />
          </div>
        </div>
      </Disclosure>
    </Section>
  );
}
