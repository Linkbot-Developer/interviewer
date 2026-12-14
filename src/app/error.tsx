"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = (error as { digest?: string })?.digest;
  useEffect(() => {
    // The server has already logged the cause; the browser only gets a reference.
    console.error("Page failed to render", digest ?? "");
  }, [digest]);
  return (
    <main id="content" className="mx-auto flex min-h-[60dvh] max-w-xl flex-col justify-center px-6 py-12">
      <h1 className="text-title2">Something went wrong</h1>
      {/* Approved wording (legal approved-wording.md, section H). */}
      <p className="text-body mt-3 text-ink-2">The page could not be loaded. Try again. If it keeps happening, give the reference below to your administrator.</p>
      <p className="mt-6">
        <Button variant="primary" onClick={() => retry()}>
          Try again
        </Button>
      </p>
      {digest && <p className="num text-caption mt-4 text-ink-3">Reference: {digest}</p>}
    </main>
  );
}
