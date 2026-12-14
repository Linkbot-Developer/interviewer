import type { ReactNode } from "react";
import { cx } from "./cx";

export type ShellWidth = "narrow" | "reading" | "wide";

/**
 * The standard centred container: 40rem (narrow: forms, login, closing, candidate pages), 46rem (reading:
 * review, transcript) or 64rem (wide: lists, compare), with 1.5rem of side padding and 2rem between its
 * children. Server-safe. Put one PageHeader first.
 */
export function PageShell({ width = "reading", as = "div", children }: { width?: ShellWidth; as?: "div" | "main"; children: ReactNode }) {
  const Tag = as;
  return <Tag className={cx("ui-shell", `ui-shell-${width}`)}>{children}</Tag>;
}
