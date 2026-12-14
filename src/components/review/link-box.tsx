"use client";

import { useEffect, useRef, useState } from "react";
import type { InviteResult } from "@/app/dashboard/actions";
import { Button } from "@/components/ui/button";
import { Note } from "@/components/ui/note";

type Created = Extract<InviteResult, { ok: true }>;

/** A freshly made interview link: focus lands on it, one button copies it, and a failed copy says so. */
export function LinkBox({ result }: { result: Created }) {
  const linkRef = useRef<HTMLInputElement>(null);
  useEffect(() => linkRef.current?.focus(), [result.link]);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(result.link);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };
  const expires = new Date(result.expiresAt).toLocaleDateString("en-GB", { dateStyle: "medium" });
  return (
    <div className="mt-3 rounded-sheet border border-edge bg-sheet p-3" role="status">
      <p className="text-body font-semibold">Interview link for {result.name}</p>
      <p className="mt-1 text-caption text-ink-2">Shown once. Copy it now; it works for one interview and expires on {expires}.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <input
          readOnly
          ref={linkRef}
          aria-label={`Interview link for ${result.name}`}
          className="ui-field min-w-0 flex-1 font-mono text-caption"
          value={result.link}
          onFocus={(e) => e.currentTarget.select()}
        />
        <Button type="button" variant="primary" icon={copy === "copied" ? "check" : "copy"} onClick={copyLink}>
          {copy === "copied" ? "Copied" : "Copy"}
        </Button>
      </div>
      {copy === "failed" && <p className="mt-2 text-body text-problem">Could not copy. Select the link and copy it yourself.</p>}
      {result.calendar && (
        <div className="mt-2">
          <Note tier={result.calendar.ok ? "plain" : "attention"} role="status">{result.calendar.message}</Note>
        </div>
      )}
    </div>
  );
}
