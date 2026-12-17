"use client";

import { Button } from "@/components/ui/button";
import { Note } from "@/components/ui/note";

/** A problem message, with a button that reloads the page when `stale` says the notice changed. */
export function ReloadNote({ message, stale, className }: { message: string; stale: boolean; className: string }) {
  return (
    <div className={`${className} space-y-3`}>
      <Note tier="problem">{message}</Note>
      {stale && (
        <Button type="button" variant="primary" onClick={() => window.location.reload()}>
          Reload this page
        </Button>
      )}
    </div>
  );
}
