"use client";

import { useActionState, useEffect, useState } from "react";
import { createJob } from "@/app/dashboard/actions";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { Disclosure } from "@/components/ui/sheet";
import { asMode, MODE_EXPLAINER, MODE_OPTIONS } from "@/components/jobs/stages/stage-plan";
import { Segmented } from "@/components/ui/segmented";
import { LANGUAGES, LENGTHS, SENIORITIES } from "@/lib/branding";
import type { StageMode } from "@/lib/stages/types";

// The guide call is one request, so the steps are an honest estimate of where it is, by time, not a report
// from the server. The last step stays until the page moves on.
const STEPS = [
  { text: "Reading the description", after: 0 },
  { text: "Drafting rounds and questions", after: 8 },
  { text: "Checking the time", after: 30 },
] as const;

function GuideProgress() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const current = STEPS.reduce((n, s, i) => (seconds >= s.after ? i : n), 0);
  return (
    <>
      <p className="text-callout">
        Step {current + 1} of {STEPS.length}: {STEPS[current]!.text}…
      </p>
      <ol aria-hidden="true" className="mt-2 space-y-1 text-caption">
        {STEPS.map((s, i) => (
          <li key={s.text} className={i === current ? "flex items-center gap-2 font-medium" : "flex items-center gap-2 text-ink-3"}>
            <Icon name={i < current ? "check" : i === current ? "clock" : "next"} size={16} />
            {s.text}
          </li>
        ))}
      </ol>
      <p className="mt-2 text-caption text-ink-2">This can take a few minutes.</p>
    </>
  );
}

export function NewJobForm() {
  const [state, action, pending] = useActionState(createJob, null);
  // Seniority, length and language have good defaults, so they sit one level deeper; the summary line
  // always shows what will be used.
  const [seniority, setSeniority] = useState("Senior");
  const [length, setLength] = useState("30");
  const [language, setLanguage] = useState("en-US");
  // How the rounds run (stages). Combined is today's behaviour and the default; the other two group rounds into stages.
  const [mode, setMode] = useState<StageMode>("combined");
  const [preset, setPreset] = useState("three");
  const languageLabel = LANGUAGES.find((l) => l.code === language)?.label ?? language;
  return (
    <form action={action} className="flex flex-col gap-6">
      <Field id="title" name="title" label="Job title" required maxLength={120} placeholder="Senior Frontend Engineer" autoComplete="off" />
      <Field
        as="textarea"
        id="description"
        name="description"
        label="Job description"
        help="The interview guide is written from this, and it is the only source the interviewer uses to answer candidates' questions about the role."
        required
        rows={8}
        placeholder="Paste the full job description"
      />
      <div className="flex flex-col gap-4 lg:[&_.ui-cards]:grid-cols-3">
        <Segmented
          name="stageMode"
          legend="How the interview runs"
          variant="cards"
          value={mode}
          onChange={(v) => setMode(asMode(v))}
          options={MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label, description: o.description }))}
        />
        <Disclosure summary={<span className="text-callout">Which one should I pick?</span>}>
          <p className="text-caption max-w-prose text-ink-2">{MODE_EXPLAINER}</p>
        </Disclosure>
        {mode !== "combined" && (
          <div className="ui-enter flex flex-col gap-3">
            <Segmented
              name="stagePreset"
              legend="Stages"
              variant="cards"
              value={preset}
              onChange={(v) => setPreset(v ?? "three")}
              options={[
                { value: "three", label: "Screen, Deep dive, Final" },
                { value: "two", label: "Screen, Final" },
                { value: "later", label: "I will set them after the guide is written" },
              ]}
            />
            <p role="status" className="text-caption text-ink-2">
              {mode === "scheduled" ? "You will set a date for each stage when you invite someone." : "You will send the link for each stage yourself, after you advance the candidate."}
            </p>
          </div>
        )}
      </div>
      <Disclosure summary={<span className="text-callout">Seniority, length and language</span>} meta={`${seniority} · ${length} min · ${languageLabel}`}>
        <div className="grid gap-4 pt-2 sm:grid-cols-3">
          <Field as="select" id="seniority" name="seniority" label="Seniority" value={seniority} onChange={(e) => setSeniority(e.target.value)}>
            {SENIORITIES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Field>
          <Field as="select" id="lengthMinutes" name="lengthMinutes" label={mode === "combined" ? "Interview length" : "Total length"} help={mode === "combined" ? undefined : "Across all stages."} value={length} onChange={(e) => setLength(e.target.value)}>
            {LENGTHS.map((m) => (
              <option key={m} value={m}>
                {m} minutes
              </option>
            ))}
          </Field>
          <Field as="select" id="language" name="language" label="Language" value={language} onChange={(e) => setLanguage(e.target.value)}>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </Field>
        </div>
      </Disclosure>
      {state?.error && !pending && <Note tier="problem">{state.error}</Note>}
      <div>
        <Button variant="primary" loading={pending}>
          {pending ? "Writing the guide…" : "Generate interview guide"}
        </Button>
        {/* Always in the page, so the change from nothing to the first step is announced. */}
        <div role="status" className="mt-4 empty:hidden">
          {pending && <GuideProgress />}
        </div>
      </div>
    </form>
  );
}
