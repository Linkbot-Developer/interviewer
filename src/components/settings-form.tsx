"use client";

import { useActionState, useEffect, useState } from "react";
import { saveSettings } from "@/app/dashboard/actions";
import { AccentPreview } from "@/components/review/accent-preview";
import { Button } from "@/components/ui/button";
import { Field, Help, Label } from "@/components/ui/field";
import { SaveStatus } from "@/components/ui/save-status";
import { Sheet } from "@/components/ui/sheet";
import { DEFAULT_ACCENT } from "@/components/ui/accent";

const clock = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export function SettingsForm({ agencyName, accentColor, retentionDays, hasLogo, privacyContact }: { agencyName: string; accentColor: string; retentionDays: number; hasLogo: boolean; privacyContact: string }) {
  const [state, action, pending] = useActionState(
    async (prev: { message: string; ok: boolean; at?: string } | null, data: FormData) => ({ ...(await saveSettings(prev, data)), at: clock() }),
    null,
  );
  const [accent, setAccent] = useState(accentColor);
  const [name, setName] = useState(agencyName);
  const [file, setFile] = useState("");
  // React resets the file input after a save; the name next to it follows.
  useEffect(() => {
    if (state?.ok) setFile("");
  }, [state]);
  return (
    <Sheet labelledBy="agency">
      <h2 id="agency" className="text-title3">Agency</h2>
      <p className="text-body mt-2 text-ink-2">Shown to candidates on every page of their interview, and how long their data is kept.</p>
      <form action={action} className="mt-6 space-y-6">
        <Field id="agencyName" name="agencyName" label="Agency name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
        <div className="space-y-6">
          <div>
            <span id="logo-label" className="ui-label">Logo (PNG, JPEG or WebP, up to 300 KB)</span>
            <div className="flex flex-wrap items-center gap-3">
              {/* A visible control around the real input, which stays focusable (focus ring on the label). */}
              <label className="ui-btn ui-btn-sm cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ink">
                Choose file
                <input id="logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-labelledby="logo-label" onChange={(e) => setFile(e.currentTarget.files?.[0]?.name ?? "")} />
              </label>
              <span className="text-caption break-all text-ink-3">{file || "No file chosen"}</span>
            </div>
            {hasLogo && (
              <label className="mt-2 flex min-h-11 items-center gap-3 text-body text-ink-2">
                <input type="checkbox" name="removeLogo" className="size-5 accent-ink" /> Remove the current logo
              </label>
            )}
          </div>
          <div>
            <Label htmlFor="accentColor">Accent colour</Label>
            <div className="flex gap-2">
              <input
                type="color"
                aria-label="Pick accent colour"
                className="h-11 w-12 shrink-0 cursor-pointer rounded-control border border-edge bg-sheet p-1"
                value={/^#[0-9a-f]{6}$/i.test(accent) ? accent : DEFAULT_ACCENT}
                onChange={(e) => setAccent(e.target.value)}
              />
              <input className="ui-field max-w-36 font-mono" id="accentColor" name="accentColor" value={accent} onChange={(e) => setAccent(e.target.value)} maxLength={7} aria-describedby="accent-help" />
            </div>
            <Help id="accent-help">Used for buttons and highlights, for candidates and in this recruiter view.</Help>
          </div>
        </div>
        <AccentPreview accent={accent} agencyName={name} />
        <div className="space-y-6">
          <Field
            id="retentionDays"
            name="retentionDays"
            type="number"
            min={1}
            max={365}
            defaultValue={retentionDays}
            required
            className="max-w-32"
            label="Keep candidate data for (days after the interview)"
            help="Shown to candidates before they consent. Transcripts, scores, flags and personal details are deleted after this period."
          />
          <Field
            id="privacyContact"
            name="privacyContact"
            defaultValue={privacyContact}
            maxLength={200}
            placeholder="privacy@your-agency.example"
            label="Contact for candidate data requests"
            help="An email address, phone number or web address. Shown to candidates so they can ask for a copy of their data, a correction, deletion, or an interview with a person. Invites cannot be created until this is set."
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" loading={pending}>{pending ? "Saving…" : "Save settings"}</Button>
          {state && (state.ok ? <SaveStatus state="saved" at={state.at} /> : <SaveStatus state="error" errorText={state.message} />)}
        </div>
        {state?.ok && state.message && <p className="text-caption text-ink-2">{state.message}</p>}
      </form>
    </Sheet>
  );
}
