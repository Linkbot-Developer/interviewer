"use client";

import { useState } from "react";
import { Button, LinkButton } from "@/components/ui/button";
import { FieldError, Help } from "@/components/ui/field";
import { AddToCalendar } from "./add-to-calendar";
import { clock, dayWords, zoneCity } from "./stage-time";
import { useCandidateZone } from "./stage-view";
import type { CandidateConfig } from "./types";

const two = (n: number) => String(n).padStart(2, "0");
const localInput = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;

/**
 * When the interview happens, on the candidate's page: the planned time with calendar buttons, a time to pick from the
 * recruiter's windows, or (for "any time before the deadline") a reminder at a time the candidate chooses.
 */
export function InterviewTime({ config }: { config: CandidateConfig }) {
  const timing = config.timing;
  return (
    <>
      {/* A stage's date block already says when; there this adds only the calendar choices. */}
      {config.calendar && <AddToCalendar calendar={config.calendar} showTime={!config.stage} />}
      {timing?.kind === "pick" && <PickTime token={config.token} slots={timing.slots} picked={timing.picked} />}
      {timing?.kind === "anytime" && !config.calendar && <Reminder expiresAt={timing.expiresAt} calendarPath={timing.calendarPath} />}
    </>
  );
}

function PickTime({ token, slots, picked }: { token: string; slots: number[]; picked: string | null }) {
  const zone = useCandidateZone(undefined);
  const [open, setOpen] = useState(!picked);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const days = new Map<string, number[]>();
  for (const t of slots) days.set(dayWords(t, zone), [...(days.get(dayWords(t, zone)) ?? []), t]);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/i/${token}/schedule`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ startsAt: Number(choice) }) });
      const out = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) return setError(out.error ?? "The time could not be saved. Try again.");
      // The page shows the new time and its calendar buttons.
      window.location.reload();
    } catch {
      setError("No connection. Check your internet and try again.");
    } finally {
      setBusy(false);
    }
  };

  if (!open)
    return (
      <div className="mt-3">
        <Button type="button" variant="quiet" onClick={() => setOpen(true)}>
          Change the time
        </Button>
      </div>
    );
  if (slots.length === 0)
    return (
      <p className="mt-6 text-ink-2">
        No times are left to pick. You can still do the interview now, or ask the agency for a new time.
      </p>
    );
  return (
    <section aria-labelledby="pick-heading" className="mt-6 space-y-3">
      <h2 id="pick-heading" className="text-title3">
        {picked ? "Pick a new time" : "Pick a time for your interview"}
      </h2>
      <label className="block">
        <span className="text-caption text-ink-2">Times are in {zoneCity(zone)} time.</span>
        <select className="ui-field mt-1 w-full" value={choice} onChange={(e) => setChoice(e.target.value)} aria-describedby={error ? "pick-error" : undefined}>
          <option value="">Choose a time</option>
          {[...days].map(([day, times]) => (
            <optgroup key={day} label={day}>
              {times.map((t) => (
                <option key={t} value={t}>
                  {day}, {clock(t, zone)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {error && (
        <FieldError id="pick-error" live>
          {error}
        </FieldError>
      )}
      <Button type="button" variant="primary" disabled={!choice} loading={busy} onClick={confirm}>
        {busy ? "Saving…" : "Confirm this time"}
      </Button>
      <Help>You can change it later on this page. You can also do the interview now.</Help>
    </section>
  );
}

function Reminder({ expiresAt, calendarPath }: { expiresAt: string; calendarPath: string }) {
  const zone = useCandidateZone(undefined);
  const [when, setWhen] = useState("");
  const ms = when ? new Date(when).getTime() : NaN;
  const ok = Number.isFinite(ms) && ms > Date.now() && ms < Date.parse(expiresAt);
  const until = `${dayWords(Date.parse(expiresAt), zone)}, ${clock(Date.parse(expiresAt), zone)}`;
  return (
    <section aria-labelledby="remind-heading" className="mt-6 space-y-3">
      <p className="text-ink-2">
        You can do the interview at any time until <strong className="font-semibold text-ink">{until}</strong>.
      </p>
      <h2 id="remind-heading" className="text-caption text-ink-2">
        Add a reminder to your calendar
      </h2>
      <input
        type="datetime-local"
        aria-label="Reminder date and time"
        className="ui-field w-full sm:w-auto"
        value={when}
        min={localInput(new Date())}
        suppressHydrationWarning
        onChange={(e) => setWhen(e.target.value)}
        aria-describedby="remind-help"
      />
      <Help id="remind-help">{when && !ok ? "Pick a time before the link stops working." : "Pick when you want to do it."}</Help>
      <div className="flex flex-wrap gap-3">
        <LinkButton plain href={`${calendarPath}?at=${ms}&to=google`} disabled={!ok} target="_blank" rel="noopener noreferrer">
          Google Calendar
        </LinkButton>
        <LinkButton plain href={`${calendarPath}?at=${ms}`} disabled={!ok} download="interview.ics">
          Apple Calendar or Outlook
        </LinkButton>
      </div>
    </section>
  );
}
