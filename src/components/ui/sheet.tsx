import { createElement, type ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icon";

/**
 * One sheet per screen. Full bleed under 640px. `density="candidate"` makes the text 17px and
 * the controls inside it 48px tall. `padded` defaults to true (24px, 16px on phones).
 */
export function Sheet({
  as = "section",
  labelledBy,
  padded = true,
  density = "recruiter",
  children,
}: {
  as?: "section" | "aside";
  labelledBy?: string;
  padded?: boolean;
  density?: "recruiter" | "candidate";
  children: ReactNode;
}) {
  return createElement(
    as,
    { className: cx("ui-sheet", padded && "ui-sheet-pad"), "data-density": density, "aria-labelledby": labelledBy },
    children,
  );
}

/** A 1px rule above and 20px of space; the first section in a sheet has no rule. */
export function Section({
  title,
  titleId,
  level = 2,
  action,
  children,
}: {
  title?: ReactNode;
  titleId?: string;
  /** The heading level of `title`: 2 (default), or 3 for a section inside a section. */
  level?: 2 | 3;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="ui-section" aria-labelledby={title && titleId ? titleId : undefined}>
      {(title || action) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {title && createElement(`h${level}`, { id: titleId, className: level === 2 ? "text-title3" : "text-callout" }, title)}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * A native <details> with a 56px summary row and a chevron. Pass `open` and `onToggle` to control it,
 * or `defaultOpen` to leave it to the browser.
 */
export function Disclosure({
  summary,
  meta,
  open,
  defaultOpen,
  onToggle,
  children,
}: {
  summary: ReactNode;
  meta?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <details
      className="ui-disclosure"
      open={open ?? defaultOpen}
      onToggle={onToggle ? (e) => onToggle(e.currentTarget.open) : undefined}
    >
      <summary>
        <span className="text-body min-w-0 flex-1 font-medium">{summary}</span>
        {meta && <span className="text-caption text-ink-3">{meta}</span>}
        <Icon name="chev" size={20} className="ui-chev" />
      </summary>
      <div className="pb-4">{children}</div>
    </details>
  );
}
