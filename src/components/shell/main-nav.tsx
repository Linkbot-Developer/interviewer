"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@/components/ui/cx";

export const NAV = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/dashboard/audit", label: "Audit" },
  { href: "/dashboard/settings", label: "Settings" },
] as const;

/** The dashboard section owns everything that is not the audit log or Settings (jobs, candidates, new job). */
export function isCurrentSection(path: string, href: string): boolean {
  if (href === "/dashboard") return !NAV.slice(1).some((n) => path.startsWith(n.href));
  return path.startsWith(href);
}

/**
 * Main navigation: three plain words. The current section is marked for assistive technology
 * (`aria-current`) and by weight and colour, not by a box or an underline. 44px hit areas.
 * On a phone it sits on its own row under the bar's first row (no menu to open).
 */
export function MainNav() {
  const path = usePathname();
  return (
    <nav aria-label="Main" className="order-3 -mx-3 flex w-full gap-1 overflow-x-auto sm:order-none sm:mx-0 sm:w-auto sm:overflow-visible">
      {NAV.map((n) => {
        const current = isCurrentSection(path, n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={current ? "page" : undefined}
            className={cx(
              "text-body inline-flex min-h-11 items-center rounded-control px-3 whitespace-nowrap transition-colors duration-200",
              current ? "font-semibold text-ink" : "font-normal text-ink-2 hover:text-ink",
            )}
          >
            {n.label}
          </Link>
        );
      })}
    </nav>
  );
}
