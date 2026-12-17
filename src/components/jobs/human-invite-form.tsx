"use client";

import { useState, type FormEvent } from "react";
import { createInviteAction } from "@/app/dashboard/actions";
import { Button } from "@/components/ui/button";
import { Field, FieldError, Help } from "@/components/ui/field";
import { AvailabilityNote } from "./availability-note";
import { CalendarPersonLine } from "./calendar-person-line";
import type { CreatedLinkData } from "./created-link";
import { NETWORK_ERROR } from "./invite-batch";

type Provider = "lark" | "microsoft" | "google" | "zoom";

/**
 * Invite one person to an interview a human runs on a meeting platform. One person only: the time and the
 * meeting link differ for every candidate, and a calendar invitation is one event per person.
 */
export function HumanInviteForm({
  jobId,
  calendarLabel,
  calendarPerson = null,
  meetingProviders,
  onCreated,
}: {
  jobId: string;
  calendarLabel: string | null;
  /** Present when the calendar is Lark: who is signed in to it on this device (null name: nobody), and where to sign in. */
  calendarPerson?: { name: string | null; connectHref: string } | null;
  meetingProviders: { id: string; label: string; refHint: string }[];
  onCreated: (items: CreatedLinkData[], batch: { done: number; total: number }) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [when, setWhen] = useState("");

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    setPending(true);
    setError(null);
    try {
      const r = await createInviteAction(jobId, {
        name: String(data.get("name")).trim(),
        email: String(data.get("email")).trim(),
        kind: "meeting",
        meetingProvider: String(data.get("meetingProvider")) as Provider,
        meetingRef: String(data.get("meetingRef") ?? ""),
        // datetime-local is the recruiter's local time; send the instant and their zone.
        startsAt: when ? new Date(when).toISOString() : undefined,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        sendInvitation: data.get("sendInvitation") === "on",
      });
      if (r.ok) {
        onCreated([{ name: r.name, link: r.link, expiresAt: r.expiresAt, calendar: r.calendar, duplicate: (r.duplicateOf?.length ?? 0) > 0 }], { done: 1, total: 1 });
        form.reset();
        setWhen("");
        document.getElementById("inv-h-name")?.focus();
      } else setError(r.error);
    } catch {
      setError(NETWORK_ERROR);
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="inv-h-name" name="name" label="Candidate name" required maxLength={120} autoComplete="off" />
        <Field id="inv-h-email" name="email" label="Email" type="email" inputMode="email" required maxLength={200} autoComplete="off" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field as="select" id="inv-h-platform" name="meetingProvider" label="Platform">
          {meetingProviders.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </Field>
        <Field id="inv-h-when" name="startsAt" type="datetime-local" label={calendarLabel ? "Date and time" : "Date and time (optional)"} value={when} onChange={(e) => setWhen(e.target.value)} />
      </div>
      {calendarPerson && calendarLabel && <AvailabilityNote id="inv-h-free" jobId={jobId} startsAt={when} timeFactor={100} calendarLabel={calendarLabel} onPick={setWhen} />}
      <Field id="inv-h-ref" name="meetingRef" label="Meeting link (optional, can be added later)" inputMode="url" maxLength={2000} placeholder="https://…" />
      {calendarLabel && (
        <label className="flex min-h-6 items-center text-body gap-2">
          <input type="checkbox" name="sendInvitation" defaultChecked className="size-4" />
          Send a calendar invitation through {calendarLabel}
        </label>
      )}
      {calendarPerson && calendarLabel && <CalendarPersonLine person={calendarPerson} calendarLabel={calendarLabel} />}
      <Help>
        The candidate&apos;s private link then asks them, before the meeting, whether the transcript may be imported and assessed. Without their agreement nothing is imported.
      </Help>
      <Help>Extra time applies to AI interviews only, so there are no adjustments here.</Help>
      {error && <FieldError live>{error}</FieldError>}
      <Button variant="primary" loading={pending} className="w-full sm:w-auto">
        {pending ? "Creating…" : "Create link"}
      </Button>
    </form>
  );
}
