import type { ReactNode } from "react";

/** Left-aligned: what is empty and when it fills (children), plus the one next action. No illustration. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="py-8">
      <p className="text-title3">{title}</p>
      {children && <div className="text-body mt-2 max-w-prose text-ink-2">{children}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
