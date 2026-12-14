"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createInviteAction, type InviteResult } from "@/app/dashboard/actions";
import { Button } from "@/components/ui/button";
import { Field, FieldError, Help } from "@/components/ui/field";
import { Disclosure } from "@/components/ui/sheet";
import { StatusChip } from "@/components/ui/status-chip";
import { AdjustmentFields, timeFactorLabel } from "./adjustment-fields";
import { AvailabilityNote } from "./availability-note";
import { CalendarPersonLine } from "./calendar-person-line";
import type { CreatedLinkData } from "./created-link";
import { aiInviteInput, batchBlocker, blankRow, createBatch, type InviteRow } from "./invite-batch";

/**
 * Invite several people to an AI interview in one go. Each row is one person with their own adjustments
 * (default none): extra time and typed answers are per person, so there is no batch-wide setting.
 * "Create N links" calls the existing create-invite action once per row, in order. A row that fails stays
 * in the form with its reason; the rest are kept.
 */
export function AiInviteRows({
  jobId,
  onCreated,
  create,
  withAdjustments = true,
  calendarLabel = null,
  calendarPerson = null,
}: {
  /** False when the call that creates the link cannot carry extra time or typed answers (a staged invitation today). */
  withAdjustments?: boolean;
  /** Connected calendar, if any. Offers an invitation per person; ignored when `create` replaces the call. */
  calendarLabel?: string | null;
  /** Present when the calendar is Lark: who is signed in to it on this device (null name: nobody), and where to sign in. */
  calendarPerson?: { name: string | null; connectHref: string } | null;
  jobId: string;
  onCreated: (items: CreatedLinkData[], batch: { done: number; total: number }) => void;
  /** Replaces the call that creates one link (a staged job creates the stage 1 link through inviteApplicant). Today's call when omitted. */
  create?: (row: InviteRow) => Promise<InviteResult>;
}) {
  const nextId = useRef(1);
  const newRow = () => blankRow(`p${nextId.current++}`);
  const [rows, setRows] = useState<InviteRow[]>(() => [newRow()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<{ n: number; total: number } | null>(null);
  const [said, setSaid] = useState("");
  const [pending, setPending] = useState(false);
  const canInvite = Boolean(calendarLabel) && !create;
  const [sendCal, setSendCal] = useState(false);
  const withTime = canInvite && sendCal;

  // Focus follows add, remove and a finished batch; the message in the status line says why.
  const focusId = useRef<string | null>(null);
  useEffect(() => {
    if (!focusId.current) return;
    document.getElementById(focusId.current)?.focus();
    focusId.current = null;
  });

  const blocker = batchBlocker(rows, { needsTime: withTime });
  const patch = (id: string, p: Partial<InviteRow>) => {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));
    setErrors((e) => {
      if (!(id in e)) return e;
      const { [id]: _gone, ...rest } = e;
      return rest;
    });
  };

  const add = () => {
    const row = newRow();
    setRows((rs) => [...rs, row]);
    focusId.current = `inv-name-${row.id}`;
    setSaid(`Person ${rows.length + 1} added.`);
  };
  const remove = (i: number) => {
    const neighbour = i > 0 ? rows[i - 1]! : rows[1]!;
    setRows(rows.filter((_, k) => k !== i));
    focusId.current = `inv-name-${neighbour.id}`;
    setSaid(`Person ${i + 1} removed.`);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || blocker) return;
    setPending(true);
    setErrors({});
    setSaid("");
    const { created, failed } = await createBatch(
      rows,
      create ??
        ((r) => createInviteAction(jobId, aiInviteInput(r, withTime, Intl.DateTimeFormat().resolvedOptions().timeZone))),
      (n, total) => setProgress({ n, total }),
    );
    setProgress(null);
    setPending(false);
    onCreated(
      created.map(({ result }) => ({ name: result.name, link: result.link, expiresAt: result.expiresAt, calendar: result.calendar, duplicate: (result.duplicateOf?.length ?? 0) > 0 })),
      { done: created.length, total: rows.length },
    );
    if (failed.length === 0) {
      const fresh = newRow();
      setRows([fresh]);
      focusId.current = `inv-name-${fresh.id}`;
      setSaid(created.length === 1 ? "1 link created." : `${created.length} links created.`);
    } else {
      setRows(failed.map((f) => f.row));
      setErrors(Object.fromEntries(failed.map((f) => [f.row.id, f.error])));
      focusId.current = `inv-name-${failed[0]!.row.id}`;
      setSaid(`${created.length} of ${rows.length} links created. ${failed.length === 1 ? "1 person needs" : `${failed.length} people need`} another try.`);
    }
  };

  const many = rows.length > 1;
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <fieldset className="min-w-0 space-y-6">
        <legend className="ui-label">People to invite</legend>
        {rows.map((row, i) => {
          const n = i + 1;
          const first = row.name.trim().split(/\s+/)[0] || `person ${n}`;
          const mark = many ? <span className="ui-label-mark"> (person {n})</span> : null;
          const adjusted = row.timeFactor !== 100 || row.allowText;
          return (
            <fieldset key={row.id} className="min-w-0 space-y-3 border-t border-rule pt-4 first:border-t-0 first:pt-0">
              <legend className="sr-only">Person {n}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  id={`inv-name-${row.id}`}
                  label={<>Candidate name{mark}</>}
                  value={row.name}
                  onChange={(e) => patch(row.id, { name: e.target.value })}
                  maxLength={120}
                  autoComplete="off"
                  required
                />
                <Field
                  id={`inv-email-${row.id}`}
                  label={<>Email{mark}</>}
                  type="email"
                  inputMode="email"
                  value={row.email}
                  onChange={(e) => patch(row.id, { email: e.target.value })}
                  maxLength={200}
                  autoComplete="off"
                  required
                />
              </div>
              {withTime && (
                <Field
                  id={`inv-when-${row.id}`}
                  type="datetime-local"
                  label={<>Date and time{mark}</>}
                  value={row.startsAt}
                  onChange={(e) => patch(row.id, { startsAt: e.target.value })}
                  required
                />
              )}
              {withTime && calendarPerson && calendarLabel && (
                <AvailabilityNote
                  id={`inv-free-${row.id}`}
                  jobId={jobId}
                  startsAt={row.startsAt}
                  timeFactor={row.timeFactor}
                  calendarLabel={calendarLabel}
                  onPick={(local) => patch(row.id, { startsAt: local })}
                />
              )}
              {withAdjustments && (
              <Disclosure
                summary={
                  <>
                    Adjustments for {first} <span className="font-normal text-ink-3">(optional)</span>
                  </>
                }
                meta={
                  adjusted ? (
                    <span className="inline-flex flex-wrap items-center justify-end gap-2">
                      {row.timeFactor !== 100 && <StatusChip status="adjustment" label={`Extra time ${timeFactorLabel(row.timeFactor)}`} />}
                      {row.allowText && <span>Typed answers</span>}
                    </span>
                  ) : undefined
                }
              >
                <AdjustmentFields
                  idPrefix={`inv-${row.id}`}
                  timeFactor={row.timeFactor}
                  allowText={row.allowText}
                  onTimeFactor={(timeFactor) => patch(row.id, { timeFactor })}
                  onAllowText={(allowText) => patch(row.id, { allowText })}
                />
              </Disclosure>
              )}
              {errors[row.id] && <FieldError live>{errors[row.id]}</FieldError>}
              {many && (
                <Button type="button" size="sm" variant="quiet" aria-label={`Remove person ${n}`} onClick={() => remove(i)}>
                  Remove person {n}
                </Button>
              )}
            </fieldset>
          );
        })}
      </fieldset>

      <Button type="button" size="sm" variant="quiet" onClick={add} disabled={rows.length >= 20} describedBy={rows.length >= 20 ? "invite-max" : undefined}>
        Add another person
      </Button>
      {rows.length >= 20 && <Help id="invite-max">Create these links first, then add more people.</Help>}

      {!calendarLabel && !create && (
        <Help>
          To send calendar invitations with the links, <Link href="/dashboard/settings" className="underline">connect a calendar in Settings</Link>.
        </Help>
      )}
      {canInvite && (
        <div className="space-y-1">
          <label className="flex min-h-6 items-center gap-2 text-body">
            <input type="checkbox" checked={sendCal} onChange={(e) => setSendCal(e.target.checked)} className="size-4" aria-describedby="invite-cal-help" />
            Send a calendar invitation through {calendarLabel}
          </label>
          <Help id="invite-cal-help">Each person gets an invitation for their own date and time, with their private link inside. Without it, you send the link yourself.</Help>
          {sendCal && calendarPerson && calendarLabel && <CalendarPersonLine person={calendarPerson} calendarLabel={calendarLabel} />}
        </div>
      )}

      <div>
        <Button variant="primary" loading={pending} disabled={Boolean(blocker)} describedBy={blocker ? "invite-why" : undefined} className="w-full sm:w-auto">
          {pending ? "Creating…" : rows.length > 1 ? `Create ${rows.length} links` : "Create link"}
        </Button>
        {blocker && !pending && <Help id="invite-why">{blocker}</Help>}
        {many && <Help>Each person gets their own link. Links are created one at a time; if one fails, the others are kept and the failed row shows why.</Help>}
      </div>
      <p role="status" className="min-h-5 text-sm text-ink-2">
        {progress ? `Creating link ${progress.n} of ${progress.total}…` : said}
      </p>
    </form>
  );
}
