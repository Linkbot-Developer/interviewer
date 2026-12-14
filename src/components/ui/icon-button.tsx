"use client";

import type { ComponentProps, MouseEvent } from "react";
import { cx } from "./cx";
import { Icon, type IconName } from "./icon";

const VARIANT = { default: "", quiet: "ui-icon-btn-quiet", danger: "ui-icon-btn-danger" } as const;

/**
 * A 44px round button with an icon and no visible text, so `label` is required: it is the accessible name
 * (and a tooltip). Inside `.bg-room` or `[data-room]` it restyles itself for the dark room. Like Button it is
 * `aria-disabled` (not natively disabled) when `disabled` or `loading`, so it stays reachable by keyboard.
 */
export function IconButton({
  icon,
  label,
  variant = "default",
  loading,
  disabled,
  className,
  onClick,
  ...rest
}: {
  icon: IconName;
  label: string;
  variant?: keyof typeof VARIANT;
  loading?: boolean;
  disabled?: boolean;
} & Omit<ComponentProps<"button">, "disabled" | "children">) {
  const inert = Boolean(loading || disabled);
  const guard = (e: MouseEvent<HTMLButtonElement>) => {
    if (inert) {
      e.preventDefault();
      return;
    }
    onClick?.(e);
  };
  return (
    <button
      type="button"
      title={label}
      {...rest}
      aria-label={label}
      aria-disabled={inert || undefined}
      aria-busy={loading || undefined}
      className={cx("ui-icon-btn", VARIANT[variant], className)}
      onClick={guard}
    >
      <Icon name={icon} size={20} />
    </button>
  );
}
