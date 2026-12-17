"use client";

import type { ComponentProps } from "react";
import { guardClick } from "./button";
import { cx } from "./cx";
import { Icon, type IconName } from "./icon";

const VARIANT = { default: "", quiet: "ui-icon-btn-quiet" } as const;

/** A round icon-only button. `label` is its accessible name and tooltip. */
export function IconButton({
  icon,
  label,
  variant = "default",
  disabled,
  className,
  onClick,
  ...rest
}: {
  icon: IconName;
  label: string;
  variant?: keyof typeof VARIANT;
  disabled?: boolean;
} & Omit<ComponentProps<"button">, "disabled" | "children">) {
  return (
    <button
      type="button"
      title={label}
      {...rest}
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={cx("ui-icon-btn", VARIANT[variant], className)}
      onClick={guardClick(Boolean(disabled), onClick)}
    >
      <Icon name={icon} size={20} />
    </button>
  );
}
