import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "./icon";

/**
 * The wayfinding header of a screen: where am I (the title), how do I get out ("Back to X"), what can I do
 * here (at most ONE primary action at the right, which wraps under the title on a phone). Server-safe.
 * `back.label` is the name of the place you go back to: `{ href: "/dashboard/settings", label: "Settings" }`
 * reads "Back to Settings".
 */
export function PageHeader({
  title,
  back,
  subtitle,
  action,
}: {
  title: ReactNode;
  back?: { href: string; label: string };
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="ui-page-header">
      {back && (
        <Link href={back.href} className="ui-back">
          <Icon name="chev" size={16} className="rotate-90" />
          Back to {back.label}
        </Link>
      )}
      <div className="ui-page-header-row">
        <h1 className="text-title2 min-w-0">{title}</h1>
        {action}
      </div>
      {subtitle && <p className="text-body max-w-prose text-ink-2">{subtitle}</p>}
    </header>
  );
}
