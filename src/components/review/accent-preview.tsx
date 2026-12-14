import { accentStyle, deriveAccent } from "@/components/ui/accent";

const HEX = /^#[0-9a-f]{6}$/i;

/** What a typed accent colour becomes: a preview of a candidate button and link, and one sentence when it was adjusted. */
export function AccentPreview({ accent, agencyName }: { accent: string; agencyName: string }) {
  const valid = HEX.test(accent);
  const tokens = deriveAccent(accent);
  return (
    <div>
      <div style={accentStyle(valid ? accent : tokens.accent)} className="rounded-control border border-rule bg-desk p-3">
        <p className="text-caption font-medium text-ink-2">Preview: candidate page</p>
        <div className="mt-2 space-y-2 rounded-control bg-sheet p-3" aria-hidden="true">
          <p className="text-body font-semibold">{agencyName || "Your agency"}</p>
          <span className="ui-btn ui-btn-primary pointer-events-none">Continue to device check</span>
          <p className="text-body">
            Links look like <span className="text-accent-ink underline underline-offset-2">this one</span>.
          </p>
        </div>
      </div>
      <p className="mt-2 text-caption text-ink-2" aria-live="polite">
        {!valid
          ? "Enter a colour like #0f5c6e. Until then the preview uses the default."
          : tokens.adjusted
            ? "Your colour was adjusted slightly so button text stays readable. Links and progress lines are also adjusted automatically. Nothing for you to fix."
            : "Links and progress lines are adjusted automatically so they stay readable. Nothing for you to fix."}
      </p>
    </div>
  );
}
