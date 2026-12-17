"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { disconnectCalendarAccountAction } from "@/app/dashboard/calendar-actions";
import { Button } from "@/components/ui/button";

export type CalendarPerson = { name: string | null; connectHref: string };

/** Says whose calendar an invitation goes on, with a way to switch to your own. */
export function CalendarPersonLine({ person, calendarLabel }: { person: CalendarPerson; calendarLabel: string }) {
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  return (
    <p className="text-sm text-ink-2" data-testid="calendar-person">
      {person.name ? (
        <>
          Invitations go on {person.name}&rsquo;s calendar.{" "}
          <Button
            type="button"
            size="sm"
            variant="quiet"
            loading={leaving}
            onClick={async () => {
              setLeaving(true);
              await disconnectCalendarAccountAction();
              setLeaving(false);
              router.refresh();
            }}
          >
            Not you?
          </Button>
        </>
      ) : (
        <>
          Invitations go on the shared calendar, not yours. <a href={person.connectHref} className="underline">Connect your {calendarLabel} account</a> to put them on your own and to see when you are free.
        </>
      )}
    </p>
  );
}
