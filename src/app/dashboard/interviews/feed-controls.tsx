"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { FieldError, Help } from "@/components/ui/field";
import { createFeedAction, revokeFeedAction } from "./actions";

/** Makes, replaces or turns off the signed-in person's calendar feed. The link is shown once, right after it is made. */
export function FeedControls({ activeSince }: { activeSince: string | null }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");

  const make = async () => {
    setBusy(true);
    setError(null);
    setCopy("idle");
    try {
      const r = await createFeedAction();
      if (r.ok) setUrl(r.url);
      else setError(r.error);
    } catch {
      setError("No reply from the server. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(url!);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };

  return (
    <div className="space-y-3 text-body">
      <p className="text-ink-2">
        Subscribe to every scheduled interview from Google Calendar (Other calendars, From URL), Apple Calendar (File, New Calendar Subscription) or Outlook (Add calendar, Subscribe from web). Each event has the candidate&rsquo;s name, the job and a link to their review page, never the candidate&rsquo;s interview link.
      </p>
      {url ? (
        <div className="space-y-2" role="status">
          <p className="font-medium">Your feed link. Shown once: copy it into your calendar now.</p>
          <div className="flex flex-wrap gap-2">
            <input readOnly aria-label="Calendar feed link" className="ui-field min-w-0 flex-1 font-mono text-caption" value={url} onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" variant="primary" icon={copy === "copied" ? "check" : "copy"} onClick={copyUrl}>
              {copy === "copied" ? "Copied" : "Copy"}
            </Button>
          </div>
          {copy === "failed" && <FieldError live>Could not copy. Select the link and copy it yourself.</FieldError>}
          <Help>Anyone with this link sees the list, so keep it to yourself. Calendar apps refresh it every few hours.</Help>
        </div>
      ) : (
        activeSince && <p className="text-ink-2">Your feed is on since {activeSince}. Make a new link if you lost it; the old one then stops working.</p>
      )}
      <div className="flex flex-wrap items-start gap-3">
        <Button type="button" variant={activeSince || url ? "quiet" : "primary"} loading={busy} onClick={make}>
          {activeSince || url ? "Make a new link" : "Make a feed link"}
        </Button>
        {(activeSince || url) && (
          <ConfirmAction
            label="Turn off the feed"
            confirmLabel="Turn off"
            question="Turn off your calendar feed?"
            consequence="Calendars subscribed to it stop updating. The interviews stay here."
            onConfirm={async () => {
              await revokeFeedAction();
              setUrl(null);
            }}
          />
        )}
      </div>
      {error && <FieldError live>{error}</FieldError>}
    </div>
  );
}
