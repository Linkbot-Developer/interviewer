"use client";

import { useEffect } from "react";
import { Icon, type IconName } from "@/components/ui/icon";
import { RichText } from "./rich";
import { CandidateShell } from "./shell";
import type { CandidateConfig } from "./types";
import { terminalContact } from "./wording";

/** Ref callback that focuses the element when it mounts. */
export const focusHeading = (el: HTMLElement | null) => el?.focus();

/** A page with nothing left to do: an icon, the title, the sentences in `children`, the agency contact line, and an optional `action`. */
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
  hero?: boolean;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <CandidateShell config={config}>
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
