import { useState } from "react";

export type CopyState = "idle" | "copied" | "failed";

/** Copies text to the clipboard and tracks whether the last copy worked. `copy` resolves to true on success. */
export function useCopy() {
  const [state, setState] = useState<CopyState>("idle");
  const copy = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
      return true;
    } catch {
      setState("failed");
      return false;
    }
  };
  return { state, copy, reset: () => setState("idle") };
}
