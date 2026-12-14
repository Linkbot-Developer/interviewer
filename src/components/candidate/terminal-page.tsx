"use client";

import { useEffect } from "react";
import { Icon, type IconName } from "@/components/ui/icon";
import { RichText } from "./rich";
import { CandidateShell } from "./shell";
import type { CandidateConfig } from "./types";
import { terminalContact } from "./wording";

/** Moves focus to a screen's heading when it appears, so keyboard and screen-reader users land on the new content. */
export const focusHeading = (el: HTMLElement | null) => el?.focus();

/**
 * One page for every state with nothing left to do here: link not valid, expired, used, data deleted, a problem on our side.
 * An icon beside the title, plain sentences, and always one next step: the agency's contact when it set one, otherwise the
 * approved fallback line. `children` are the approved sentences; `action` is an extra control (a withdrawal, a retry).
 */
export function TerminalPage({
  config,
  title,
  icon,
  tone = "neutral",
  contact = true,
  hero = false,
  action,
  children,
}: {
  config: CandidateConfig;
  title: string;
  icon: IconName;
  tone?: "neutral" | "ok";
  contact?: boolean;
  /** The closing page is a hero (title1); every other terminal page is a plain title2. */
  hero?: boolean;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <CandidateShell config={config}>
      {/* One icon above the title says the state (done, expired, not valid) at a glance; the title says it in words. */}
      <span className={tone === "ok" ? "flex text-ok" : "flex text-ink-2"}>
        <Icon name={icon} size={24} />
      </span>
      <h1 ref={focusHeading} tabIndex={-1} className={`mt-3 break-words outline-none ${hero ? "text-title1" : "text-title2"}`}>
        {title}
      </h1>
      <div className="mt-3 space-y-3 text-ink-2">{children}</div>
      {contact && (
        <p className="mt-6 text-ink">
          <RichText value={terminalContact({ agency: config.agencyName, days: config.retentionDays, contact: config.privacyContact })} mailto />
        </p>
      )}
      {action && <div className="mt-6">{action}</div>}
    </CandidateShell>
  );
}
