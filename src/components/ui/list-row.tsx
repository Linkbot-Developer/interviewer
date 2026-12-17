import Link from "next/link";
import type { ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icon";

type StackBelow = 640 | 760 | 900 | 1000;
const STACK: Record<StackBelow, string> = {
  640: "ui-row-stack-640",
  760: "ui-row-stack-760",
  900: "ui-row-stack-900",
  1000: "ui-row-stack-1000",
};

/**
 * A row for a <ul className="ui-divide">. With `href` and no `actions` the whole row is the link;
 * with actions, only the primary text links.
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
  const rowClass = cx("ui-row", STACK[stackBelow]);
  const secondaryLine = secondary && <div className="text-caption text-ink-2">{secondary}</div>;

  if (href && !actions) {
    return (
      <li>
        <Link href={href} className={rowClass}>
          <div className="min-w-0">
            <div className="text-body font-medium">{primary}</div>
            {secondaryLine}
          </div>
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
      <div className={rowClass}>
        <div className="min-w-0">
          {href ? (
            <Link href={href} aria-label={ariaLabel} className="ui-row-link text-body font-medium underline-offset-4 hover:underline">
              {primary}
            </Link>
          ) : (
            <div className="text-body font-medium">{primary}</div>
          )}
          {secondaryLine}
        </div>
        {meta || actions ? (
          <div className="ui-row-meta">
            {meta}
            {actions}
          </div>
        ) : null}
      </div>
    </li>
  );
}
