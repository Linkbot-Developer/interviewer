import { PageShell } from "@/components/ui/page-shell";
import { Icon } from "@/components/ui/icon";
import { Sheet } from "@/components/ui/sheet";
import { AgencyMark } from "./agency-mark";
import { StepLine } from "./step-line";
import type { CandidateConfig } from "./types";

/** The frame of every light candidate screen: skip link, agency header with "Step N of 3" outside stage links, then one sheet. */
export function CandidateShell({ config, step, children }: { config: CandidateConfig; step?: 1 | 2; children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-desk py-6 text-ink sm:py-8">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-control focus:border focus:border-edge focus:bg-sheet focus:px-3 focus:py-2"
      >
        Skip to main content
      </a>
      <PageShell as="main" width="narrow">
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <AgencyMark config={config} />
          {step && !config.stage && <StepLine step={step} />}
        </header>
        <div id="main" tabIndex={-1} className="outline-none">
          <Sheet density="candidate" padded={false}>
            <div className="p-4 sm:p-6 md:p-8">{children}</div>
          </Sheet>
        </div>
      </PageShell>
    </div>
  );
}

export function BackLink({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="ui-back mb-4" aria-disabled={disabled || undefined} onClick={() => !disabled && onClick()}>
      <Icon name="chev" size={16} className="rotate-90" />
      Back to {label}
    </button>
  );
}
