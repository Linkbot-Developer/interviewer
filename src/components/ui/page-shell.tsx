import type { ReactNode } from "react";
import { cx } from "./cx";

export type ShellWidth = "fill" | "narrow" | "reading" | "wide";

/**
 * The page container with the vertical rhythm (2rem between its children). Server-safe. Put one PageHeader first.
 *
 * Recruiter pages (inside the dashboard layout, `.ui-app`): the shell FILLS the window, with no maximum width and no
 * centring. Use `fill` (the default). Keep a readable measure only for running text and forms, with the helpers
 * `.ui-measure-prose` and `.ui-measure-form` on that block, and lay out the rest with `.ui-split`, `.ui-tiles`,
 * `.ui-main-aside` and `.ui-sticky` (see README). `reading` and `wide` are kept for compatibility and behave like
 * `fill` there; `narrow` there is a 40rem column aligned left.
 *
 * Candidate pages (outside `.ui-app`): `narrow` is the centred 40rem column. Nothing else changes.
 */
export function PageShell({ width = "fill", as = "div", children }: { width?: ShellWidth; as?: "div" | "main"; children: ReactNode }) {
  const Tag = as;
  return <Tag className={cx("ui-shell", `ui-shell-${width}`)}>{children}</Tag>;
}
