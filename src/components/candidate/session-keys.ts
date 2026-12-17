type KeyEventLike = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean };

const ZOOM_KEYS = new Set(["+", "-", "=", "0", "_"]);

/** The label the recruiter sees for a keyboard shortcut, or null when the key press is not one. Zoom keys and Control+Option are not shortcuts. */
export function shortcutLabel(e: KeyEventLike): string | null {
  if ((e.ctrlKey || e.metaKey) && e.key.length === 1) {
    if (ZOOM_KEYS.has(e.key) || (e.ctrlKey && e.altKey)) return null;
    return `${e.metaKey ? "Cmd" : "Ctrl"}+${e.shiftKey ? "Shift+" : ""}${e.key.toUpperCase()}`;
  }
  if (e.altKey && e.key === "Tab") return "Alt+Tab";
  if (e.key === "PrintScreen") return "PrintScreen";
  return null;
}
