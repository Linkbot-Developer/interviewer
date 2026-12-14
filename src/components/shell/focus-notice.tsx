"use client";

import { useEffect, useRef } from "react";

/** A message that takes focus when it appears, so keyboard and screen-reader users land on the result of their action. */
export function FocusNotice({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <p ref={ref} tabIndex={-1} role="status" className={className}>
      {children}
    </p>
  );
}
