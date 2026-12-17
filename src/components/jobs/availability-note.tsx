"use client";

import { useEffect, useRef, useState } from "react";
import { checkAvailabilityAction, type Availability } from "@/app/dashboard/calendar-actions";
import { Button } from "@/components/ui/button";
import { localValue } from "./timing-draft";

const day = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const at = (d: Date) => `${day.format(d)}, ${clock.format(d)}`;

/** Under a date and time field: says whether the person the invitation goes on is free then, and offers the next free times. */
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

  return (
    <div id={id} role="status" aria-live="polite" className="min-h-5 text-sm text-ink-2">
      {checking ? <>Checking {calendarLabel}…</> : answer && <AnswerText answer={answer} calendarLabel={calendarLabel} onPick={onPick} />}
    </div>
  );
}

function AnswerText({ answer, calendarLabel, onPick }: { answer: Availability; calendarLabel: string; onPick: (local: string) => void }) {
  if (answer.state === "free") return <>Free in {calendarLabel} at that time.</>;
  if (answer.state === "error") return answer.message;
  if (answer.state !== "busy") return null;
  const first = answer.conflicts[0]!;
  return (
    <>
      <span className="font-medium text-ink">Busy in {calendarLabel}</span> at that time ({at(new Date(first.start))} to {clock.format(new Date(first.end))}).
      {answer.suggestions.length > 0 && (
        <span className="mt-2 flex flex-wrap items-center gap-2">
          <span>Free instead:</span>
          {answer.suggestions.map((s) => (
            <Button key={s} type="button" size="sm" variant="quiet" onClick={() => onPick(localValue(new Date(s)))}>
              {at(new Date(s))}
            </Button>
          ))}
        </span>
      )}
    </>
  );
}
