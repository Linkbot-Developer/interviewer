"use client";

import Link from "next/link";
import type { AnchorHTMLAttributes, ComponentProps, MouseEvent } from "react";
import { cx, joinIds } from "./cx";
import { Icon, type IconName } from "./icon";

export type ButtonVariant = "default" | "primary" | "quiet" | "danger";

type ButtonLook = {
  variant?: ButtonVariant;
  size?: "md" | "sm";
  disabled?: boolean;
  /** Id of the visible line that says why the button is disabled. */
  describedBy?: string;
  icon?: IconName;
};

const VARIANT: Record<ButtonVariant, string> = {
  default: "",
  primary: "ui-btn-primary",
  quiet: "ui-btn-quiet",
  danger: "ui-btn-danger",
};

function classes({ variant = "default", size = "md" }: ButtonLook, className?: string) {
  return cx("ui-btn", VARIANT[variant], size === "sm" && "ui-btn-sm", className);
}

/** A click handler that cancels the click (and any form submit) while `inert`, and otherwise calls `onClick`. */
export function guardClick(inert: boolean, onClick?: (e: MouseEvent<HTMLButtonElement>) => void) {
  return (e: MouseEvent<HTMLButtonElement>) => {
    if (inert) {
      e.preventDefault();
      return;
    }
    onClick?.(e);
  };
}

export function Button({
  variant,
  size,
  loading,
  disabled,
  describedBy,
  icon,
  className,
  children,
  onClick,
  ...rest
}: ButtonLook & { loading?: boolean } & Omit<ComponentProps<"button">, "disabled">) {
  const inert = Boolean(loading || disabled);
  return (
    <button
      {...rest}
      className={classes({ variant, size }, className)}
      aria-disabled={inert || undefined}
      aria-busy={loading || undefined}
      aria-describedby={joinIds(describedBy, rest["aria-describedby"])}
      onClick={guardClick(inert, onClick)}
    >
      {icon && <Icon name={icon} size={16} />}
      {children}
    </button>
  );
}

export function LinkButton({
  variant,
  size,
  disabled,
  describedBy,
  icon,
  className,
  children,
  href,
  onClick,
  plain,
  ...rest
}: ButtonLook & {
  href: string;
  /** A full browser navigation with no client routing or prefetch. */
  plain?: boolean;
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  const linkClass = classes({ variant, size }, className);
  const ariaDescribedBy = joinIds(describedBy, rest["aria-describedby"]);
  const content = (
    <>
      {icon && <Icon name={icon} size={16} />}
      {children}
    </>
  );
  if (disabled) {
    return (
      <a
        {...rest}
        role="link"
        tabIndex={0}
        className={linkClass}
        aria-disabled="true"
        aria-describedby={ariaDescribedBy}
        onClick={(e) => e.preventDefault()}
      >
        {content}
      </a>
    );
  }
  if (plain) {
    return (
      <a {...rest} href={href} className={linkClass} aria-describedby={ariaDescribedBy} onClick={onClick}>
        {content}
      </a>
    );
  }
  return (
    <Link {...rest} href={href} className={linkClass} aria-describedby={ariaDescribedBy} onClick={onClick}>
      {content}
    </Link>
  );
}
