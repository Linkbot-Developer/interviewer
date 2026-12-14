import type { ReactNode } from "react";

/**
 * The sticky translucent bar at the foot of a long page: the one primary action (a decision, Save, Invite)
 * stays in reach. `children` is the content on the left (a status line, SaveStatus), `action` the buttons on
 * the right. One per screen. Server-safe; the buttons inside may be client components.
 */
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
