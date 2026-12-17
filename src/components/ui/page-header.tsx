import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "./icon";

/** A screen's header: an optional "Back to {back.label}" link, the h1 title with one action, and a subtitle. */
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
