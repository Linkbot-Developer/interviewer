"use client";

import { useActionState, useId, useState, useTransition } from "react";
import { importTranscriptAction, previewTranscript, saveIntegrations, type TranscriptPick, type TranscriptPreview } from "@/app/dashboard/actions";
import { Button } from "@/components/ui/button";
import { Field, FieldError, Help } from "@/components/ui/field";
import { Note } from "@/components/ui/note";
import { SaveStatus } from "@/components/ui/save-status";
import { Sheet } from "@/components/ui/sheet";

export type ProviderStatus = { id: string; label: string; missing: string[] };

const clock = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** Settings: the calendar used for invitations, and the platforms whose transcripts may be imported. */
export function IntegrationsForm({ calendars, calendarProvider, platforms, enabled }: { calendars: ProviderStatus[]; calendarProvider: string | null; platforms: ProviderStatus[]; enabled: string[] }) {
  const [state, action, pending] = useActionState(
    async (prev: { message: string; ok: boolean; at?: string } | null, data: FormData) => ({ ...(await saveIntegrations(prev, data)), at: clock() }),
    null,
  );
  const notConnected = calendars.filter((c) => c.missing.length);
  return (
    <Sheet labelledBy="integrations">
      <h2 id="integrations" className="text-title3">Calendar and meeting platforms</h2>
      <p className="text-body mt-2 text-ink-2">Credentials are environment variables (see the README). Nothing here records or joins a meeting.</p>
      <form action={action} className="mt-6 space-y-6">
        <Field
          as="select"
          id="cal"
          name="calendarProvider"
          label="Send interview invitations through"
          defaultValue={calendarProvider ?? ""}
          help={
            <>
              The invitation&apos;s meeting link is the candidate&apos;s private link.
              {notConnected.length > 0 && <> Not connected: {notConnected.map((c) => `${c.label} needs ${c.missing.join(", ")}`).join("; ")}.</>}
            </>
          }
        >
          <option value="">No calendar: I send links myself</option>
          {calendars.map((c) => (
            <option key={c.id} value={c.id}>{c.label}{c.missing.length ? " (not connected)" : ""}</option>
          ))}
        </Field>
        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="ui-label p-0">Human-led interviews: allow transcript import from</legend>
          <p className="ui-help mb-2">Off by default. A person interviews on the platform; with the candidate&apos;s agreement given on their private link beforehand, the text transcript is imported and scored like an AI interview. Recruiters can always upload a transcript file instead of connecting the platform.</p>
          <div className="space-y-3">
            {platforms.map((p) => (
              <label key={p.id} className="flex min-h-11 items-start gap-3">
                <input type="checkbox" name={`transcript_${p.id}`} defaultChecked={enabled.includes(p.id)} className="mt-1 size-5 shrink-0 accent-ink" />
                <span className="text-body">
                  {p.label}
                  <span className="block text-caption text-ink-3">
                    {p.missing.length ? `Platform not connected (${p.missing.join(", ")}): file upload only.` : "Connected: fetch by meeting link, or upload a file."}
                    {p.id === "google" && " Legal review first: Google states the Meet REST API is not intended for evaluating people."}
                    {p.id === "lark" && " Needs a Lark Pro or Enterprise plan and cloud recording for Minutes transcripts."}
                    {p.id === "zoom" && " Needs AI Companion transcripts or cloud recording."}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <Button loading={pending}>{pending ? "Saving…" : "Save"}</Button>
          {state && (state.ok ? <SaveStatus state="saved" at={state.at} /> : <SaveStatus state="error" errorText={state.message} />)}
        </div>
        {state?.ok && state.message && <p className="text-caption text-ink-2">{state.message}</p>}
      </form>
    </Sheet>
  );
}

/** Step 3 of a meeting import: fetch or upload, pick which speaker is the candidate, import. */
export function TranscriptImport({ candidateId, platformLabel, platformConnected, hasRef }: { candidateId: string; platformLabel: string; platformConnected: boolean; hasRef: boolean }) {
  const [pick, setPick] = useState<TranscriptPick | null>(null);
  const [preview, setPreview] = useState<TranscriptPreview | null>(null);
  const [speaker, setSpeaker] = useState("");
  const [done, setDone] = useState<{ ok: boolean; message: string } | null>(null);
  const [fileName, setFileName] = useState("");
  const [pending, startTransition] = useTransition();
  const ids = useId();

  const load = (p: TranscriptPick) => {
    setPick(p);
    setDone(null);
    setSpeaker("");
    startTransition(async () => {
      try {
        setPreview(await previewTranscript(candidateId, p));
      } catch {
        setPreview({ ok: false, error: "The transcript could not be read. Check your connection and try again." });
      }
    });
  };
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    if (file.size > 500_000) return setPreview({ ok: false, error: "The file is too large. Transcripts are text files under 500 KB." });
    load({ source: "file", fileName: file.name, content: await file.text() });
  };

  const fetchWhy = !hasRef ? "Add the join link or the transcript source first (step 1)." : null;
  const importWhy = !speaker ? "Choose which speaker is the candidate first." : null;
  const fetching = pending && pick?.source === "platform";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {platformConnected && (
          <Button type="button" disabled={pending || Boolean(fetchWhy)} describedBy={fetchWhy ? `${ids}-fetch-why` : undefined} loading={fetching} onClick={() => load({ source: "platform" })}>
            {fetching ? "Fetching…" : `Fetch from ${platformLabel}`}
          </Button>
        )}
        {/* A visible control: the real file input is hidden but keeps focus, and the label shows the focus ring. */}
        <label className="ui-btn cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ink">
          Upload transcript file
          <input type="file" id={`${ids}-file`} accept=".vtt,.srt,.txt,text/vtt,text/plain" className="sr-only" onChange={(e) => void onFile(e.currentTarget.files?.[0])} />
        </label>
        {fileName && <span className="text-caption break-all text-ink-2">{fileName}</span>}
      </div>
      {fetchWhy && platformConnected && <Help id={`${ids}-fetch-why`}>{fetchWhy}</Help>}
      <Help>.vtt, .srt or .txt exported from {platformLabel}. Never upload recordings.</Help>
      {preview && !preview.ok && <FieldError live>{preview.error}</FieldError>}
      {preview?.ok && !done?.ok && (
        <fieldset className="m-0 min-w-0 rounded-sheet border border-rule p-3 sm:p-4">
          <legend className="px-1 text-body font-semibold">Which speaker is the candidate?</legend>
          {preview.startedAt && (
            <p className="mb-1 text-body">Meeting started {new Date(preview.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.</p>
          )}
          {preview.note && <p className="mb-1 text-caption text-ink-2">{preview.note}</p>}
          {preview.mismatch && <div className="mb-2"><Note tier="attention" role="alert">{preview.mismatch}</Note></div>}
          <p className="mb-2 text-caption text-ink-3">Only this speaker&apos;s words are assessed. Everyone else counts as the interviewer.</p>
          <div className="space-y-1">
            {preview.speakers.map((s) => (
              <label key={s.speaker} className="flex min-h-11 items-start gap-3 py-1">
                <input type="radio" name="speaker" value={s.speaker} checked={speaker === s.speaker} onChange={() => setSpeaker(s.speaker)} className="mt-1 size-5 shrink-0 accent-ink" />
                <span className="min-w-0 text-body">
                  <span className="font-medium">{s.speaker}</span> <span className="num text-ink-3">({s.segments} turn{s.segments === 1 ? "" : "s"}, {s.words} words)</span>
                  <span className="block text-caption text-ink-3">Sample of their words:</span>
                  <span className="said block text-body text-ink-2">“{s.sample}”</span>
                </span>
              </label>
            ))}
          </div>
          <div className="mt-3">
            <Button
              type="button"
              variant="primary"
              disabled={pending || !speaker || !pick}
              loading={pending && pick !== null && Boolean(speaker) && !fetching}
              describedBy={importWhy ? `${ids}-import-why` : undefined}
              onClick={() =>
                pick &&
                startTransition(async () => {
                  try {
                    setDone(await importTranscriptAction(candidateId, pick, speaker));
                  } catch {
                    setDone({ ok: false, message: "The import did not go through. Check your connection and try again." });
                  }
                })
              }
            >
              {pending && speaker ? "Importing…" : "Import transcript"}
            </Button>
            {importWhy && <Help id={`${ids}-import-why`}>{importWhy}</Help>}
          </div>
        </fieldset>
      )}
      {done && (done.ok ? <p role="status" className="text-body text-ink">{done.message}</p> : <FieldError live>{done.message}</FieldError>)}
    </div>
  );
}
