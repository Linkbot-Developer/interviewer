"use client";

import { useEffect, useRef } from "react";

/** A status message that takes keyboard focus when it mounts. */
export function FocusNotice({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <p ref={ref} tabIndex={-1} role="status" className={className}>
      {children}
    </p>
  );
}
