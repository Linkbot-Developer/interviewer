"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { PageShell } from "@/components/ui/page-shell";
import { Sheet } from "@/components/ui/sheet";
import { ERROR_CANDIDATE } from "@/components/candidate/wording";

// The error boundary has no agency or token to show, so this page uses the same sheet and the same one next step:
// try again, and the reference to give the recruiter. The sentence is approved-wording section H.
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = (error as { digest?: string })?.digest;
  useEffect(() => {
    // The server has already logged the cause; the browser only gets a reference.
    console.error("Page failed to render", digest ?? "");
    document.title = "Something went wrong";
  }, [digest]);
  return (
    <div className="min-h-dvh bg-desk py-6 text-ink sm:py-8">
      <PageShell as="main" width="narrow">
        <div id="main" tabIndex={-1} className="outline-none">
          <Sheet density="candidate" padded={false}>
            <div className="p-4 sm:p-6 md:p-8">
              <span className="flex text-ink-2">
                <Icon name="alert" size={24} />
              </span>
              <h1 className="text-title2 mt-3">Something went wrong</h1>
              <p className="mt-3 text-ink-2">{ERROR_CANDIDATE}</p>
              <p className="mt-6">
                <Button variant="primary" onClick={() => retry()}>
                  Try again
                </Button>
              </p>
              {digest && <p className="num text-caption mt-4 text-ink-3">Reference: {digest}</p>}
            </div>
          </Sheet>
        </div>
      </PageShell>
    </div>
  );
}
