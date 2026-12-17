import type { ReactNode } from "react";

/** Sticky bar at the foot of a long page: `children` on the left, the `action` buttons on the right. */
export function ActionBar({ children, action, label }: { children?: ReactNode; action: ReactNode; label?: string }) {
  return (
    <div className="ui-actionbar" role="region" aria-label={label ?? "Actions"}>
      <div className="ui-actionbar-inner">
        <div className="text-caption min-w-0 text-ink-2">{children}</div>
        <div className="flex flex-wrap items-center gap-3">{action}</div>
      </div>
    </div>
  );
}
