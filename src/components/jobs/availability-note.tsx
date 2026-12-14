"use client";

import { useEffect, useRef, useState } from "react";
import { checkAvailabilityAction, type Availability } from "@/app/dashboard/calendar-actions";
import { Button } from "@/components/ui/button";
import { toLocalInputValue } from "./invite-batch";

const day = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const at = (d: Date) => `${day.format(d)}, ${clock.format(d)}`;

/**
 * Under a date and time field: says whether the person the invitation goes on is free then, and offers
 * the next free times. It reads busy times only. Nothing here blocks sending: it is advice, not a gate.
 */
export function AvailabilityNote({
  id,
  jobId,
  startsAt,
  timeFactor,
  calendarLabel,
  onPick,
}: {
  id: string;
  jobId: string;
  /** The datetime-local value. */
  startsAt: string;
  timeFactor: number;
  calendarLabel: string;
  onPick: (local: string) => void;
}) {
  const [answer, setAnswer] = useState<Availability | null>(null);
  const [checking, setChecking] = useState(false);
  const ticket = useRef(0);

  useEffect(() => {
    const when = startsAt ? new Date(startsAt) : null;
    if (!when || Number.isNaN(when.getTime())) {
      setAnswer(null);
      setChecking(false);
      return;
    }
    const mine = ++ticket.current;
    setChecking(true);
    // A short pause, so typing a time does not ask once per keystroke.
    const timer = setTimeout(async () => {
      const result = await checkAvailabilityAction({ jobId, startsAt: when.toISOString(), timeFactor, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }).catch(
        (): Availability => ({ state: "error", message: "The calendar could not be checked. You can still send the invitation." }),
      );
      if (mine !== ticket.current) return;
      setAnswer(result);
      setChecking(false);
    }, 600);
    return () => clearTimeout(timer);
  }, [jobId, startsAt, timeFactor]);

  let body: React.ReactNode = null;
  if (checking) body = <>Checking {calendarLabel}…</>;
  else if (answer?.state === "free") body = <>Free in {calendarLabel} at that time.</>;
  else if (answer?.state === "error") body = answer.message;
  else if (answer?.state === "busy") {
    const first = answer.conflicts[0]!;
    body = (
      <>
        <span className="font-medium text-ink">Busy in {calendarLabel}</span> at that time ({at(new Date(first.start))} to {clock.format(new Date(first.end))}).
        {answer.suggestions.length > 0 && (
          <span className="mt-2 flex flex-wrap items-center gap-2">
            <span>Free instead:</span>
            {answer.suggestions.map((s) => (
              <Button key={s} type="button" size="sm" variant="quiet" onClick={() => onPick(toLocalInputValue(new Date(s)))}>
                {at(new Date(s))}
              </Button>
            ))}
          </span>
        )}
      </>
    );
  }
  // "unknown" says nothing: not every calendar can report busy times.
  return (
    <div id={id} role="status" aria-live="polite" className="min-h-5 text-sm text-ink-2">
      {body}
    </div>
  );
}
