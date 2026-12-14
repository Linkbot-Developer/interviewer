"use client";

import Link from "next/link";
import type { AnchorHTMLAttributes, ComponentProps, MouseEvent } from "react";
import { cx } from "./cx";
import { Icon, type IconName } from "./icon";

export type ButtonVariant = "default" | "primary" | "quiet" | "danger";

export type ButtonOwnProps = {
  variant?: ButtonVariant;
  size?: "md" | "sm";
  /** The label stays (change it to a progressive verb yourself: "Saving…"); the button is aria-disabled and aria-busy. */
  loading?: boolean;
  /** Rendered as aria-disabled="true", so the button stays in the tab order. Click and Enter are ignored. */
  disabled?: boolean;
  /** Id of the visible reason line (a <Help id>) that says why the button is disabled. */
  describedBy?: string;
  /** Leading icon. */
  icon?: IconName;
};

const VARIANT: Record<ButtonVariant, string> = {
  default: "",
  primary: "ui-btn-primary",
  quiet: "ui-btn-quiet",
  danger: "ui-btn-danger",
};

function classes({ variant = "default", size = "md" }: ButtonOwnProps, className?: string) {
  return cx("ui-btn", VARIANT[variant], size === "sm" && "ui-btn-sm", className);
}

const join = (...ids: Array<string | undefined>) => ids.filter(Boolean).join(" ") || undefined;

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
}: ButtonOwnProps & Omit<ComponentProps<"button">, "disabled">) {
  const inert = Boolean(loading || disabled);
  // aria-disabled does not stop a click, and Enter inside a form clicks the default button,
  // so the guard also cancels the form submission.
  const guard = (e: MouseEvent<HTMLButtonElement>) => {
    if (inert) {
      e.preventDefault();
      return;
    }
    onClick?.(e);
  };
  return (
    <button
      {...rest}
      className={classes({ variant, size }, className)}
      aria-disabled={inert || undefined}
      aria-busy={loading || undefined}
      aria-describedby={join(describedBy, rest["aria-describedby"])}
      onClick={guard}
    >
      {icon && <Icon name={icon} size={16} />}
      {children}
    </button>
  );
}

export function LinkButton({
  variant,
  size,
  loading,
  disabled,
  describedBy,
  icon,
  className,
  children,
  href,
  onClick,
  plain,
  ...rest
}: ButtonOwnProps & {
  href: string;
  /** A real browser navigation, no client routing and no prefetch: for an address that is not a page (an API route that redirects away). */
  plain?: boolean;
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  const inert = Boolean(loading || disabled);
  const content = (
    <>
      {icon && <Icon name={icon} size={16} />}
      {children}
    </>
  );
  if (inert) {
    // A link with no destination: kept focusable so the reason line can be reached.
    return (
      <a
        {...rest}
        role="link"
        tabIndex={0}
        className={classes({ variant, size }, className)}
        aria-disabled="true"
        aria-busy={loading || undefined}
        aria-describedby={join(describedBy, rest["aria-describedby"])}
        onClick={(e) => e.preventDefault()}
      >
        {content}
      </a>
    );
  }
  if (plain) {
    return (
      <a {...rest} href={href} className={classes({ variant, size }, className)} aria-describedby={join(describedBy, rest["aria-describedby"])} onClick={onClick}>
        {content}
      </a>
    );
  }
  return (
    <Link
      {...rest}
      href={href}
      className={classes({ variant, size }, className)}
      aria-describedby={join(describedBy, rest["aria-describedby"])}
      onClick={onClick}
    >
      {content}
    </Link>
  );
}
