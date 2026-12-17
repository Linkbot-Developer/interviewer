/** Joins class names, skipping anything falsy. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** Joins element ids for aria-describedby; undefined when there are none. */
export function joinIds(...ids: Array<string | undefined>): string | undefined {
  return cx(...ids) || undefined;
}
