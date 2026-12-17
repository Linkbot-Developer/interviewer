/** The agency accent as derived colour tokens that always meet contrast. Port of tools/contrast.py derive(). */
import type { CSSProperties } from "react";
import { clamp } from "@/lib/clamp";

export const DEFAULT_ACCENT = "#2f67e0";

type AccentTokens = {
  accent: string;
  fill: string;
  on: "#171a21" | "#ffffff";
  hover: string;
  pressed: string;
  adjusted: boolean;
  ink: string;
  onDark: string;
};

const INK = "#171a21";
const WHITE = "#ffffff";
const SHEET = "#fcfcfb";
const DESK = "#e9ecef";
const ROOM = "#15182a";
const TILE = "#1e212e";

type Rgb = [number, number, number];

const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;

function roundHalfEven(v: number): number {
  const floor = Math.floor(v);
  const diff = v - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

const hex = (c: Rgb): string =>
  "#" + c.map((v) => clamp(roundHalfEven(v), 0, 255).toString(16).padStart(2, "0")).join("");

function luminance(h: string): number {
  const [r, g, b] = rgb(h).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function mix(a: string, b: string, t: number): string {
  const A = rgb(a);
  const B = rgb(b);
  return hex([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]);
}

function bestOn(c: string): { on: AccentTokens["on"]; ratio: number } {
  const withInk = contrast(c, INK);
  const withWhite = contrast(c, WHITE);
  return withInk >= withWhite ? { on: INK, ratio: withInk } : { on: WHITE, ratio: withWhite };
}

/** First 1% step from `from` toward `target` whose colour satisfies `ok`; the target itself if none does. */
function stepToward(from: string, target: string, ok: (c: string) => boolean): { steps: number; color: string } {
  for (let i = 0; i <= 100; i++) {
    const color = mix(from, target, i / 100);
    if (ok(color)) return { steps: i, color };
  }
  return { steps: 101, color: target };
}

const meets = (need: number, surfaces: string[]) => (c: string) => surfaces.every((s) => contrast(c, s) >= need);

/**
 * Steps `fill` by `t` away from its on-colour. When that barely changes it, steps toward the on-colour
 * instead, as long as the on-colour keeps 4.5:1.
 */
function pressStep(fill: string, on: AccentTokens["on"], t: number): string {
  const far = mix(fill, on === WHITE ? INK : WHITE, t);
  if (contrast(far, fill) >= 1.05) return far;
  const near = mix(fill, on, t);
  return contrast(near, on) >= 4.5 ? near : far;
}

/** Any input that is not six hex digits (with or without #) derives from DEFAULT_ACCENT. */
export function deriveAccent(input: string): AccentTokens {
  const m = /^#?([0-9a-f]{6})$/i.exec(typeof input === "string" ? input.trim() : "");
  const accent = m ? `#${m[1]!.toLowerCase()}` : DEFAULT_ACCENT;

  let fill = accent;
  if (bestOn(accent).ratio < 4.5) {
    const readable = (c: string) => bestOn(c).ratio >= 4.5;
    const towardWhite = stepToward(accent, WHITE, readable);
    const towardInk = stepToward(accent, INK, readable);
    fill = towardWhite.steps < towardInk.steps ? towardWhite.color : towardInk.color;
  }

  const on = bestOn(fill).on;
  return {
    accent,
    fill,
    hover: pressStep(fill, on, 0.08),
    pressed: pressStep(fill, on, 0.16),
    on,
    adjusted: fill !== accent,
    ink: stepToward(accent, INK, meets(4.5, [SHEET, DESK])).color,
    onDark: stepToward(accent, WHITE, meets(3, [ROOM, TILE])).color,
  };
}

/** Style object for a page's wrapper element: sets the six CSS variables the primitives read. */
export function accentStyle(input: string): CSSProperties {
  const t = deriveAccent(input);
  return {
    "--accent-fill": t.fill,
    "--accent-hover": t.hover,
    "--accent-pressed": t.pressed,
    "--on-accent": t.on,
    "--accent-ink": t.ink,
    "--accent-on-dark": t.onDark,
  } as CSSProperties;
}
