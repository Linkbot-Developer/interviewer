import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/ui/icon";
import { cx } from "@/components/ui/cx";

export type ImportStep = {
  title: string;
  /** done: finished. current: the one to do now. blocked: cannot be done (the body says why). todo: waits for an earlier step. */
  state: "done" | "current" | "blocked" | "todo";
  /** The word beside the title: the state in words, never by colour alone. */
  stateLabel: string;
  children: ReactNode;
};

const ICON: Record<ImportStep["state"], IconName> = { done: "check", current: "next", blocked: "alert", todo: "clock" };
const TONE: Record<ImportStep["state"], string> = { done: "text-ok", current: "text-info", blocked: "text-problem", todo: "text-ink-3" };

/**
 * The steps of a meeting import, one open at a time: the current step shows its form; a finished or blocked
 * step is one line (title and state in words) that opens on demand.
 */
export function ImportSteps({ steps }: { steps: ImportStep[] }) {
  return (
    <ol className="ui-divide">
      {steps.map((s, i) => {
        const head = (
          <>
            <span className="text-callout min-w-0 flex-1">
              <span className="num text-ink-3">{i + 1}.</span> {s.title}
            </span>
            <span className={cx("text-caption inline-flex items-center gap-1 font-medium", TONE[s.state])}>
              <Icon name={ICON[s.state]} size={14} />
              {s.stateLabel}
            </span>
          </>
        );
        const open = s.state === "current" || s.state === "todo";
        return (
          <li key={s.title} className="py-4">
            {open ? (
              <>
                <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1">{head}</h3>
                <div className="mt-3">{s.children}</div>
              </>
            ) : (
              <details className="group">
                <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 [&::-webkit-details-marker]:hidden">
                  {head}
                  <Icon name="chev" size={20} className="text-ink-3 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
                </summary>
                <div className="mt-3">{s.children}</div>
              </details>
            )}
          </li>
        );
      })}
    </ol>
  );
}
