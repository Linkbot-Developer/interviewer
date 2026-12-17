import { shortcutLabel } from "./session-keys";

type Signal = "tab_hidden" | "window_blur" | "paste" | "copy" | "shortcut" | "typed_text" | "extra_display" | "long_silence" | "camera_off";

/** Posts one session signal to the interview's event log; a failed post is ignored. */
export const report = (type: Signal, detail?: string, count?: number) =>
  void fetch("/api/interview/events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, detail, count }), keepalive: true }).catch(() => {});

/** Reports time away from the page, the number of keys typed, shortcuts, copy, cut, paste and an extended desktop. Returns the cleanup. */
export function watchSessionSignals(ended: () => boolean): () => void {
  let awaySince: number | null = null;
  let awayKind: "tab_hidden" | "window_blur" = "window_blur";
  const away = () => {
    if (awaySince === null) awaySince = Date.now();
    if (document.hidden) awayKind = "tab_hidden";
  };
  const back = () => {
    if (awaySince === null || document.hidden) return;
    const seconds = Math.round((Date.now() - awaySince) / 1000);
    awaySince = null;
    if (seconds >= 1 && !ended()) report(awayKind, `away for ${seconds}s`);
    awayKind = "window_blur";
  };
  const onVisibility = () => (document.hidden ? away() : back());

  let typedCount = 0;
  const flushTyped = () => {
    const count = typedCount;
    typedCount = 0;
    if (count > 0 && !ended()) report("typed_text", undefined, count);
  };
  const typedTimer = setInterval(flushTyped, 5000);
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing || e.repeat) return;
    const shortcut = shortcutLabel(e);
    if (shortcut) return report("shortcut", shortcut);
    if ((e.ctrlKey || e.metaKey) && e.key.length === 1) return;
    if (e.key.length !== 1) return;
    if (e.key === " " && (e.target as HTMLElement | null)?.closest("button, a, summary, [role=button]")) return;
    if (e.key.trim()) typedCount += 1;
    if (typedCount >= 150) flushTyped();
  };
  const onCopy = (e: ClipboardEvent) => report("copy", e.type);
  const onPaste = (e: ClipboardEvent) => report("paste", `${e.clipboardData?.getData("text").length ?? 0} characters`);

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("blur", away);
  window.addEventListener("focus", back);
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("copy", onCopy);
  document.addEventListener("cut", onCopy);
  document.addEventListener("paste", onPaste);
  if ((window.screen as Screen & { isExtended?: boolean }).isExtended === true) report("extra_display", "the browser reports an extended desktop");

  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("blur", away);
    window.removeEventListener("focus", back);
    clearInterval(typedTimer);
    flushTyped();
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("copy", onCopy);
    document.removeEventListener("cut", onCopy);
    document.removeEventListener("paste", onPaste);
  };
}
