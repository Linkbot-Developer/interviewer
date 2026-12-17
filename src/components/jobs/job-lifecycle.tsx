"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteJob, setJobArchived, type JobActionResult } from "@/app/dashboard/jobs/actions";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";

/**
 * Archive, restore and delete for one job. Delete is offered only for a job nobody was invited to: once a candidate
 * exists, archiving is how a job is closed, and each candidate's data goes on its own retention date or from their page.
 */
export function JobLifecycle({ jobId, archived, deletable }: { jobId: string; archived: boolean; deletable: boolean }) {
  const [result, setResult] = useState<JobActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const fail = { ok: false as const, error: "That did not work. Check your connection and try again." };
  const toggle = () =>
    startTransition(async () => {
      try {
        setResult(await setJobArchived(jobId, !archived));
      } catch {
        setResult(fail);
      }
    });
  const remove = async () => {
    try {
      const r = await deleteJob(jobId);
      if (r.ok) router.replace("/dashboard");
      else setResult(r);
    } catch {
      setResult(fail);
    }
  };
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Button type="button" loading={pending} onClick={toggle}>
          {pending ? (archived ? "Restoring…" : "Archiving…") : archived ? "Restore job" : "Archive job"}
        </Button>
        <p className="text-caption mt-2 max-w-prose text-ink-2">
          {archived
            ? "Archived: hidden from the dashboard's job list and closed to new candidates. Links already sent still work. Restoring opens it again."
            : "Hides the job from the dashboard's job list and closes it to new candidates. Links already sent still work, and candidate data keeps its deletion dates."}
        </p>
      </div>
      <div>
        {deletable ? (
          <ConfirmAction
            label="Delete job"
            confirmLabel="Delete job"
            question="Delete this job and its interview guide?"
            consequence="Nobody was invited to it, so no candidate data is affected. An audit entry with the job's title stays. This cannot be undone."
            onConfirm={remove}
          />
        ) : (
          <p className="text-caption max-w-prose text-ink-2">
            Candidates were invited to this job, so it cannot be deleted: archive it instead. To remove a candidate, withdraw their invite or delete their data from their page.
          </p>
        )}
      </div>
      <p role="status" className="text-caption text-ink-2">
        {result?.ok && (
          <span className="inline-flex items-center gap-1.5">
            <Icon name="check" size={14} />
            {result.message}
          </span>
        )}
      </p>
      {result && !result.ok && <FieldError live>{result.error}</FieldError>}
    </div>
  );
}
