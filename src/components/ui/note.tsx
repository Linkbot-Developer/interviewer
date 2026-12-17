import type { ReactNode } from "react";
import { cx } from "./cx";
import { Icon, type IconName } from "./icon";

type Tier = "info" | "attention" | "problem" | "plain";

const TIER: Record<Tier, string | false> = {
  info: false,
  attention: "ui-note-attention",
  problem: "ui-note-problem",
  plain: "ui-note-plain",
};

/** A banner with an icon. A `problem` note is role="alert" unless you pass a role. */
export function Note({
  tier,
  title,
  icon,
  role,
  children,
}: {
  tier: Tier;
  title?: ReactNode;
  icon?: IconName;
  role?: "status" | "alert" | "note";
  children: ReactNode;
}) {
  const name: IconName = icon ?? (tier === "attention" || tier === "problem" ? "alert" : "info");
  return (
    <div className={cx("ui-note", TIER[tier])} role={role ?? (tier === "problem" ? "alert" : undefined)}>
      <Icon name={name} size={20} />
      <div className="min-w-0">
        {title && <p className="font-semibold">{title}</p>}
        <div>{children}</div>
      </div>
    </div>
  );
}
