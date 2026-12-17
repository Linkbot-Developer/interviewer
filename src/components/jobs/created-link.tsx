"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Note } from "@/components/ui/note";

export type CreatedLinkData = { name: string; link: string; expiresAt: number; calendar?: { ok: boolean; message: string }; duplicate?: boolean };

const expires = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** One link made in this visit: the person, the link and its Copy button. The full link is stored only as a hash, so this is the only time it can be copied. */
export function CreatedLink({ item, id, onCopied }: { item: CreatedLinkData; id: string; onCopied?: () => void }) {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(item.link);
      setCopy("copied");
      onCopied?.();
    } catch {
      setCopy("failed");
    }
  };
  return (
    <li className="py-3 first:pt-0">
      <p className="text-sm">
        <span className="font-semibold">{item.name}</span>
        {item.expiresAt > 0 && <span className="text-ink-3"> · expires {expires(item.expiresAt)}</span>}
      </p>
      <div className="mt-2 flex gap-2">
        <input readOnly id={id} aria-label={`Interview link for ${item.name}`} className="ui-field min-w-0 flex-1 text-caption font-mono" value={item.link} onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" icon={copy === "copied" ? "check" : "copy"} onClick={onCopy}>
          {copy === "copied" ? "Copied" : "Copy"}
          <span className="sr-only"> link for {item.name}</span>
        </Button>
      </div>
      <p role="status" className="text-caption mt-1 text-ink-2">
        {copy === "failed" && "Could not copy. Select the link and copy it yourself."}
      </p>
      {item.calendar && (
        <p className={`text-sm ${item.calendar.ok ? "text-ink-2" : "text-problem"}`} role={item.calendar.ok ? undefined : "alert"}>
          {item.calendar.message}
        </p>
      )}
      {item.duplicate && (
        <div className="mt-2">
          <Note tier="attention">Another candidate with this email is already invited to this job. This link was created anyway.</Note>
        </div>
      )}
    </li>
  );
}
