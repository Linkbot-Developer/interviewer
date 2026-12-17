"use client";

import { LinkButton } from "@/components/ui/button";
import { whenWords, zoneCity } from "./stage-time";
import type { CalendarInfo } from "./types";
import { useCandidateZone } from "./stage-view";

/** The planned time, unless `showTime` is false, and links that add it to Google Calendar or download it as an .ics file. */
export function AddToCalendar({ calendar, showTime = true }: { calendar: CalendarInfo; showTime?: boolean }) {
  const zone = useCandidateZone(undefined);
  const ms = Date.parse(calendar.startsAt);
  return (
    <section aria-labelledby="cal-heading" className="mt-6 space-y-3">
      {showTime && (
        <p className="text-callout text-ink">
          Planned for {whenWords(ms, zone)} <span className="text-ink-2">({zoneCity(zone)} time)</span>
        </p>
      )}
      <h2 id="cal-heading" className="text-caption text-ink-2">
        Add it to your calendar
      </h2>
      <div className="flex flex-wrap gap-3">
        <LinkButton plain href={calendar.googleUrl} target="_blank" rel="noopener noreferrer">
          Google Calendar
        </LinkButton>
        <LinkButton plain href={calendar.icsUrl} download="interview.ics">
          Apple Calendar or Outlook
        </LinkButton>
      </div>
    </section>
  );
}
