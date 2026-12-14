import Link from "next/link";
import type { ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icon";

// Width of the list (not the screen) under which the columns stack: a container query on `.ui-divide`.
// A fixed set, so every case is a static class.
export type StackBelow = 640 | 760 | 900 | 1000;
const STACK: Record<StackBelow, string> = {
  640: "ui-row-stack-640",
  760: "ui-row-stack-760",
  900: "ui-row-stack-900",
  1000: "ui-row-stack-1000",
};

/**
 * A 56px row for a <ul className="ui-divide">. The whole row is the link when `href` is set and there
 * are no `actions`; with actions, only the primary text links. Actions are visible buttons named for the
 * person (no popover menu).
 */
export function ListRow({
  href,
  ariaLabel,
  primary,
  secondary,
  meta,
  actions,
  stackBelow = 760,
}: {
  href?: string;
  ariaLabel?: string;
  primary: ReactNode;
  secondary?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  stackBelow?: StackBelow;
}) {
  const stack = STACK[stackBelow] ?? STACK[760];
  const text = (
    <div className="min-w-0">
      <div className="text-body font-medium">{primary}</div>
      {secondary && <div className="text-caption text-ink-2">{secondary}</div>}
    </div>
  );
  const side =
    meta || actions ? (
      <div className="ui-row-meta">
        {meta}
        {actions}
      </div>
    ) : null;

  if (href && !actions) {
    // The chevron is the sign that the row navigates.
    return (
      <li>
        {/* No aria-label: the row text (name first) is the link name, so the visible and spoken names match (WCAG 2.5.3). */}
        <Link href={href} className={cx("ui-row", stack)}>
          {text}
          <div className="ui-row-meta">
            {meta}
            <Icon name="chev" size={16} className="ui-row-chev -rotate-90" />
          </div>
        </Link>
      </li>
    );
  }
  return (
    <li>
      <div className={cx("ui-row", stack)}>
        {href ? (
          <div className="min-w-0">
            <Link href={href} aria-label={ariaLabel} className="ui-row-link text-body font-medium underline-offset-4 hover:underline">
              {primary}
            </Link>
            {secondary && <div className="text-caption text-ink-2">{secondary}</div>}
          </div>
        ) : (
          text
        )}
        {side}
      </div>
    </li>
  );
}
