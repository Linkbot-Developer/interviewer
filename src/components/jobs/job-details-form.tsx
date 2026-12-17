"use client";

import { useActionState } from "react";
import { updateJobDetails, type JobActionResult } from "@/app/dashboard/jobs/actions";
import { Button } from "@/components/ui/button";
import { Field, FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { LANGUAGES, LENGTHS, SENIORITIES } from "@/lib/branding";
import type { JobDetails } from "@/lib/job-input";

/**
 * The job's own details. Fields the server will not change (see editableDetails) are shown disabled with the reason;
 * a disabled control is not submitted, so the server keeps its value.
 */
export function JobDetailsForm({ jobId, details, editable }: { jobId: string; details: JobDetails; editable: readonly (keyof JobDetails)[] }) {
  const [result, dispatch, pending] = useActionState<JobActionResult | null, FormData>(updateJobDetails, null);
  const locked = (k: keyof JobDetails) => !editable.includes(k);
  const anyLocked = editable.length < 5;
  return (
    <form action={dispatch} className="flex max-w-prose flex-col gap-4">
      <input type="hidden" name="jobId" value={jobId} />
      <Field id="job-title" name="title" label="Job title" required maxLength={120} defaultValue={details.title} autoComplete="off" />
      <Field
        as="textarea"
        id="job-description"
        name="description"
        label="Job description"
        rows={6}
        defaultValue={details.description}
        disabled={locked("description")}
        help={locked("description") ? undefined : "The interviewer answers candidates' questions about the role from this. Changing it does not rewrite the guide."}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field as="select" id="job-seniority" name="seniority" label="Seniority" defaultValue={details.seniority} disabled={locked("seniority")}>
          {SENIORITIES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Field>
        <Field as="select" id="job-length" name="lengthMinutes" label="Interview length" defaultValue={String(details.lengthMinutes)} disabled={locked("lengthMinutes")}>
          {LENGTHS.map((m) => (
            <option key={m} value={m}>
              {m} minutes
            </option>
          ))}
        </Field>
        <Field as="select" id="job-language" name="language" label="Language" defaultValue={details.language} disabled={locked("language")}>
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </Field>
      </div>
      {anyLocked && (
        <p className="text-caption text-ink-2">
          The description, seniority, length and language are fixed once the job is published, because candidates are interviewed with them. To change them, duplicate the job.
        </p>
      )}
      {result && !result.ok && <FieldError live>{result.error}</FieldError>}
      <div className="flex flex-wrap items-center gap-3">
        <Button loading={pending}>{pending ? "Saving…" : "Save details"}</Button>
        <p role="status" className="text-caption text-ink-2">
          {result?.ok && (
            <span className="inline-flex items-center gap-1.5">
              <Icon name="check" size={14} />
              {result.message}
            </span>
          )}
        </p>
      </div>
    </form>
  );
}
