"use client";

import { useState } from "react";
import { updateInviteTimingAction } from "@/app/dashboard/timing-actions";
import { Button } from "@/components/ui/button";
import { Field, FieldError, Help } from "@/components/ui/field";
import { MAX_WINDOWS } from "@/lib/timing";
import { draftProblem, draftToInput, type TimingDraft, type TimingKind } from "./timing-draft";

// When one AI interview happens, as the recruiter sets it, in the invite dialog and when editing an invite.

export { defaultDraft, draftFrom, type StoredTiming, type TimingDraft } from "./timing-draft";

const KINDS: { value: TimingKind; label: string; help: string }[] = [
  { value: "anytime", label: "Any time before the link expires", help: "The AI interviewer is always available. The candidate starts when they like and can add a reminder to their calendar." },
  { value: "fixed", label: "At a set time", help: "The candidate's link shows the time with Add to calendar for Google Calendar, Apple Calendar and Outlook." },
  { value: "pick", label: "The candidate picks a time", help: "The candidate picks a half-hour slot inside your windows on their link, then can add it to their calendar." },
];

export function TimingFields({ idPrefix, value, onChange, label }: { idPrefix: string; value: TimingDraft; onChange: (d: TimingDraft) => void; /** Distinguishes the group when a form has several people. */ label?: string }) {
  const set = (p: Partial<TimingDraft>) => onChange({ ...value, ...p });
  const setWindow = (i: number, p: Partial<{ from: string; to: string }>) => set({ windows: value.windows.map((w, k) => (k === i ? { ...w, ...p } : w)) });
  const kind = KINDS.find((k) => k.value === value.kind)!;
  return (
    <div className="space-y-3">
      <fieldset className="min-w-0">
        <legend className="ui-label">When{label ? <span className="ui-label-mark"> ({label})</span> : null}</legend>
        <div className="mt-2 space-y-2">
          {KINDS.map((k) => (
            <label key={k.value} className="flex min-h-6 items-center gap-2 text-body">
              <input type="radio" name={`${idPrefix}-timing`} value={k.value} checked={value.kind === k.value} onChange={() => set({ kind: k.value })} className="size-4" aria-describedby={`${idPrefix}-timing-help`} />
              {k.label}
            </label>
          ))}
        </div>
        <Help id={`${idPrefix}-timing-help`}>{kind.help}</Help>
      </fieldset>

      {value.kind === "fixed" && <Field id={`${idPrefix}-at`} type="datetime-local" label="Date and time" value={value.at} onChange={(e) => set({ at: e.target.value })} required />}

      {value.kind === "pick" && (
        <fieldset className="min-w-0 space-y-2">
          <legend className="ui-label">Windows the candidate can pick from</legend>
          {value.windows.map((w, i) => (
            <div key={i} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <Field id={`${idPrefix}-w${i}-from`} type="datetime-local" label={`From${value.windows.length > 1 ? ` (window ${i + 1})` : ""}`} value={w.from} onChange={(e) => setWindow(i, { from: e.target.value })} required />
              <Field id={`${idPrefix}-w${i}-to`} type="datetime-local" label={`To${value.windows.length > 1 ? ` (window ${i + 1})` : ""}`} value={w.to} onChange={(e) => setWindow(i, { to: e.target.value })} required />
              {value.windows.length > 1 && (
                <Button type="button" size="sm" variant="quiet" aria-label={`Remove window ${i + 1}`} onClick={() => set({ windows: value.windows.filter((_, k) => k !== i) })}>
                  Remove
                </Button>
              )}
            </div>
          ))}
          {value.windows.length < MAX_WINDOWS && (
            <Button type="button" size="sm" variant="quiet" onClick={() => set({ windows: [...value.windows, { from: "", to: "" }] })}>
              Add a window
            </Button>
          )}
        </fieldset>
      )}

      <Field id={`${idPrefix}-expires`} type="date" label="Link works until" value={value.expiresOn} onChange={(e) => set({ expiresOn: e.target.value })} required />
    </div>
  );
}

/** Edits one sent invite's timing and expiry: the fields plus Save, for the edit-candidate dialog. */
export function TimingEditor({ candidateId, initial, onSaved }: { candidateId: string; initial: TimingDraft; onSaved?: () => void }) {
  const [draft, setDraft] = useState(initial);
  const [pending, setPending] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const problem = draftProblem(draft);
  const save = async () => {
    if (problem || pending) return;
    setPending(true);
    setSaid(null);
    try {
      const r = await updateInviteTimingAction(candidateId, draftToInput(draft));
      setSaid(r.ok ? { ok: true, text: "Saved. The candidate's link shows the new timing." } : { ok: false, text: r.error });
      if (r.ok) onSaved?.();
    } catch {
      setSaid({ ok: false, text: "No reply from the server. Reload the page to see whether it was saved." });
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="space-y-4">
      <TimingFields idPrefix={`edit-${candidateId}`} value={draft} onChange={setDraft} />
      <div>
        <Button type="button" variant="primary" loading={pending} disabled={Boolean(problem)} describedBy={problem ? `edit-${candidateId}-why` : undefined} onClick={save}>
          {pending ? "Saving…" : "Save timing"}
        </Button>
        {problem && !pending && <Help id={`edit-${candidateId}-why`}>{problem}</Help>}
      </div>
      {said && (said.ok ? <p role="status" className="text-sm text-ink-2">{said.text}</p> : <FieldError live>{said.text}</FieldError>)}
    </div>
  );
}
