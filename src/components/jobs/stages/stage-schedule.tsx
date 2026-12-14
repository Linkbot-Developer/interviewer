"use client";

import { useEffect, useState, type FormEvent } from "react";
import { inviteApplicant } from "@/app/dashboard/stages/actions";
import { Button } from "@/components/ui/button";
import { Field, FieldError, Help } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import type { StageDef } from "@/lib/stages/types";
import type { CreatedLinkData } from "../created-link";
import { Disclosure } from "@/components/ui/sheet";
import { AdjustmentFields } from "../adjustment-fields";
import { rowProblem } from "../invite-batch";
import { ADJUST_HINT } from "./stage-invite";
import { checkSlots, clockIn, formatIn, scheduleBlocker, windowFor, zonedToUtc, zoneName } from "./schedule";
import { stageHeading, stageKindLine } from "./stage-plan";

/** One key per invitation inside a dialog open. */
export const scheduleKey = (open: string, seq: number) => `${open}:${seq}`;

const zones = (): string[] => {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
};

/**
 * Invite one person to a staged interview on set dates: a date and time for every stage. One person at a time, because the dates differ
 * per person. The times are typed in the candidate's zone (shown), converted to UTC here, and the server checks them again; its message
 * is what is shown if it disagrees. The link for stage 1 comes back now; later stages get theirs when you advance the person.
 */
export function StageSchedule({
  jobId,
  stages,
  agencyTz,
  idempotencyKey,
  onCreated,
}: {
  jobId: string;
  stages: StageDef[];
  /** The agency's own zone, shown beside the candidate's when it differs. Omitted when it is not known. */
  agencyTz?: string;
  /** One per dialog open: a repeat submit with the same key returns the same application. */
  idempotencyKey: string;
  onCreated: (items: CreatedLinkData[], batch: { done: number; total: number }) => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [tz, setTz] = useState("UTC");
  const [starts, setStarts] = useState<string[]>(() => stages.map(() => ""));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  // The key names one invitation, not the whole dialog open: it moves on after each success and when the email changes,
  // so a second person in the same open is never answered with the first person's application. A retry of the same person keeps it.
  const [seq, setSeq] = useState(0);
  const [timeFactor, setTimeFactor] = useState(100);
  const [allowText, setAllowText] = useState(false);
  const key = scheduleKey(idempotencyKey, seq);

  // The browser's zone is the best first guess for the candidate's; the recruiter changes it when it is not.
  useEffect(() => setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"), []);

  const all = zones();
  const options = all.includes(tz) ? all : [tz, ...all];
  const ms = starts.map((s) => (s ? zonedToUtc(s, tz) : null));
  const checks = checkSlots(stages.map((s) => ({ title: s.title, lengthMin: s.lengthMin })), ms, now, tz);
  const problem = rowProblem({ name, email });
  const blocker = problem === "name" ? "Enter a name." : problem === "email" ? "Enter a valid email." : scheduleBlocker(checks);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || blocker) return;
    setPending(true);
    setError(null);
    try {
      const windows = stages.map((s, i) => ({ stageId: s.id, ...windowFor(ms[i]!, s.lengthMin) }));
      const r = await inviteApplicant(jobId, { name: name.trim(), email: email.trim(), mode: "scheduled", stages, windows, timeZone: tz, timeFactor, allowText, idempotencyKey: key });
      if (r.ok && r.firstLink) {
        onCreated([{ name: name.trim(), link: r.firstLink, expiresAt: windows[0]!.closeAt, duplicate: (r.duplicateOf?.length ?? 0) > 0 }], { done: 1, total: 1 });
        setSeq((n) => n + 1);
        setTimeFactor(100);
        setAllowText(false);
        setName("");
        setEmail("");
        setStarts(stages.map(() => ""));
      } else setError(r.error ?? "The invitation could not be created.");
    } catch {
      setError("No reply from the server. The invitation may already exist: reload the page and check the candidates list before you try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="sched-name" label="Candidate name" value={name} maxLength={120} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        <Field id="sched-email" label="Email" type="email" value={email} autoComplete="off" onChange={(e) => { setEmail(e.target.value); setSeq((n) => n + 1); }} />
      </div>
      <Field
        as="select"
        id="sched-tz"
        label="Candidate's time zone"
        value={tz}
        onChange={(e) => setTz(e.target.value)}
        help={agencyTz ? `Times below are entered in this zone. The agency's own zone is ${zoneName(now, agencyTz)}.` : "Times below are entered in this zone."}
      >
        {options.map((z) => (
          <option key={z} value={z}>
            {z.replace(/_/g, " ")}
          </option>
        ))}
      </Field>

      <ol className="flex flex-col gap-4">
        {stages.map((s, i) => {
          const at = ms[i];
          const check = checks[i]!;
          const w = at ? windowFor(at, s.lengthMin) : null;
          return (
            <li key={s.id} className="flex flex-col gap-2 rounded-card border border-rule p-4">
              <p className="text-callout">{stageHeading(i + 1, stages.length, s.title)}</p>
              <p className="text-caption text-ink-2">{stageKindLine(s)}</p>
              <Field
                id={`sched-${i}`}
                type="datetime-local"
                label={`Date and time for stage ${i + 1}`}
                value={starts[i]}
                onChange={(e) => setStarts((cur) => cur.map((v, k) => (k === i ? e.target.value : v)))}
                error={starts[i] ? (check.error ?? undefined) : undefined}
              />
              {at && (
                <dl className="text-caption grid gap-x-4 gap-y-1 text-ink-2 sm:grid-cols-[auto_1fr]">
                  <dt>Candidate sees</dt>
                  <dd className="num">
                    {formatIn(at, tz)} ({zoneName(at, tz)})
                  </dd>
                  {agencyTz && agencyTz !== tz && (
                    <>
                      <dt>Agency time</dt>
                      <dd className="num">
                        {formatIn(at, agencyTz)} ({zoneName(at, agencyTz)})
                      </dd>
                    </>
                  )}
                  {w && (
                    <>
                      <dt>The link works</dt>
                      <dd className="num">
                        from {clockIn(w.openAt, tz)} to {clockIn(w.closeAt, tz)}
                      </dd>
                    </>
                  )}
                </dl>
              )}
              {check.note && (
                <p className="text-caption inline-flex items-start gap-1 font-medium text-attn">
                  <Icon name="alert" size={14} />
                  <span>{check.note}</span>
                </p>
              )}
            </li>
          );
        })}
      </ol>

      <Disclosure summary={<>Adjustments <span className="font-normal text-ink-3">(optional)</span></>}>
        <AdjustmentFields idPrefix="sched" timeFactor={timeFactor} allowText={allowText} onTimeFactor={setTimeFactor} onAllowText={setAllowText} />
        {stages.some((s) => s.kind === "meeting") && <Help>{ADJUST_HINT}</Help>}
      </Disclosure>

      <Note tier="info">
        You get the link for Stage 1 now. The link for each later stage is made when you advance the person from the stage before, because a stage opens only at its time and after you advance them.
      </Note>

      <div>
        <Button variant="primary" loading={pending} disabled={Boolean(blocker)} describedBy={blocker ? "sched-why" : undefined}>
          {pending ? "Creating…" : "Create invitation"}
        </Button>
        {blocker && <Help id="sched-why">{blocker}</Help>}
        {error && <FieldError live>{error}</FieldError>}
      </div>
    </form>
  );
}
