import { describe, expect, it } from "vitest";
import { shortcutLabel } from "@/components/candidate/session-keys";

const key = (k: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

// Audit A-06 and decision D10: browser zoom and screen-reader key combinations are not "keyboard shortcuts" in the
// session signals the notice describes (copying, pasting and tab switching still are).
describe("shortcutLabel", () => {
  it("names an ordinary shortcut the way the recruiter sees it", () => {
    expect(shortcutLabel(key("c", { ctrlKey: true }))).toBe("Ctrl+C");
    expect(shortcutLabel(key("t", { metaKey: true, shiftKey: true }))).toBe("Cmd+Shift+T");
  });

  it("does not count browser zoom (Ctrl or Cmd with + - = 0)", () => {
    for (const k of ["+", "-", "=", "0", "_"]) {
      expect(shortcutLabel(key(k, { ctrlKey: true })), `Ctrl+${k}`).toBeNull();
      expect(shortcutLabel(key(k, { metaKey: true })), `Cmd+${k}`).toBeNull();
    }
  });

  it("does not count Control+Option (the VoiceOver modifier) or Ctrl+Alt (AltGr on Windows)", () => {
    expect(shortcutLabel(key("h", { ctrlKey: true, altKey: true }))).toBeNull();
    expect(shortcutLabel(key("ArrowRight", { ctrlKey: true, altKey: true }))).toBeNull();
  });

  it("keeps counting Alt+Tab and PrintScreen", () => {
    expect(shortcutLabel(key("Tab", { altKey: true }))).toBe("Alt+Tab");
    expect(shortcutLabel(key("PrintScreen"))).toBe("PrintScreen");
  });

  it("says nothing about plain typing, arrows or a lone modifier", () => {
    expect(shortcutLabel(key("a"))).toBeNull();
    expect(shortcutLabel(key("Control", { ctrlKey: true }))).toBeNull();
    expect(shortcutLabel(key("Tab"))).toBeNull();
  });
});
