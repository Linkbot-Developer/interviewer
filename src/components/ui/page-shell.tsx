import type { ReactNode } from "react";
import { cx } from "./cx";

type ShellWidth = "fill" | "narrow" | "reading" | "wide";

/** The page container with vertical rhythm between its children. */
export function PageShell({ width = "fill", as: Tag = "div", children }: { width?: ShellWidth; as?: "div" | "main"; children: ReactNode }) {
  return <Tag className={cx("ui-shell", `ui-shell-${width}`)}>{children}</Tag>;
}
