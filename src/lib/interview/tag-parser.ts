import type { Action } from "./state";

const TAG = /^\s*\[\[(stay|advance|end|redirect)\]\]\s*/i;

/**
 * Strips the leading [[stay|advance|end|redirect]] tag from a streamed reply.
 * Feed deltas to push(); it returns the text that is safe to show so far.
 */
export function createTagParser() {
  let buffer = "";
  let resolved = false;
  let action: Action = "stay";
  return {
    push(delta: string): string {
      if (resolved) return delta;
      buffer += delta;
      const match = TAG.exec(buffer);
      if (match) {
        resolved = true;
        action = match[1]!.toLowerCase() as Action;
        return buffer.slice(match[0].length);
      }
      const trimmed = buffer.trimStart();
      if (trimmed === "" || /^\[(\[[a-z]{0,8}\]?)?$/i.test(trimmed)) return "";
      resolved = true;
      return buffer;
    },
    /** Call at end of stream; returns any text still held back. */
    flush(): string {
      if (resolved) return "";
      resolved = true;
      return buffer;
    },
    get action() {
      return action;
    },
  };
}
