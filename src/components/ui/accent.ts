import type { CSSProperties } from "react";

/**
 * The agency accent as six tokens that always meet contrast (DESIGN.md, "Agency accent rule").
 * Port of tools/contrast.py derive(): 1% mix steps, WCAG 2.x relative luminance.
 * The raw agency colour is never used directly; see `accentStyle` for the CSS variables.
 */

export const DEFAULT_ACCENT = "#2f67e0"; // Linkbot blue-fill (wave 6 brand); white text on it is 5.08:1

export type AccentTokens = {
  /** The agency value, #rrggbb (the default when the input was not a colour). */
  accent: string;
  /** --accent-fill: the accent, or nudged toward white or ink until its on-colour reaches 4.5:1. */
  fill: string;
  /** --on-accent: the better of ink and white on the fill. */
  on: "#171a21" | "#ffffff";
  /** --accent-hover: the fill stepped (mostly away from its on-colour, so contrast goes up); on-colour stays at 4.5:1. */
  hover: string;
  /** --accent-pressed: the fill stepped further away from its on-colour. */
  pressed: string;
  /** fill differs from accent: Settings says the colour was adjusted slightly. */
  adjusted: boolean;
  /** --accent-ink: toward ink until 4.5:1 on sheet and desk (link text, current-page underline, lines). */
  ink: string;
  /** --accent-on-dark: toward white until 3:1 on room and room tile. */
  onDark: string;
};

const INK = "#171a21";
const WHITE = "#ffffff";
const SHEET = "#fcfcfb";
const DESK = "#e9ecef";
const ROOM = "#15182a"; // wave 6 brand: navy-2
const TILE = "#1e212e"; // wave 6 brand: navy

type Rgb = [number, number, number];

const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;

// Python's round() sends exact halves to the even neighbour; Math.round sends them up.
// Mirroring it keeps this file identical to the reference on every input.
function roundHalfEven(v: number): number {
  const floor = Math.floor(v);
  const diff = v - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

const hex = (c: Rgb): string =>
  "#" + c.map((v) => Math.max(0, Math.min(255, roundHalfEven(v))).toString(16).padStart(2, "0")).join("");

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

/** First 1% step from `accent` toward `target` whose colour satisfies `ok`; 101 steps if none does. */
function stepToward(accent: string, target: string, ok: (c: string) => boolean): { steps: number; color: string } {
  for (let i = 0; i <= 100; i++) {
    const color = mix(accent, target, i / 100);
    if (ok(color)) return { steps: i, color };
  }
  return { steps: 101, color: accent };
}

const NORMAL_HEX = /^#?([0-9a-f]{6})$/i;

/** Any input that is not six hex digits (with or without #) derives from DEFAULT_ACCENT. */
export function deriveAccent(input: string): AccentTokens {
  const m = NORMAL_HEX.exec(typeof input === "string" ? input.trim() : "");
  const accent = m ? `#${m[1]!.toLowerCase()}` : DEFAULT_ACCENT;

  let fill = accent;
  if (bestOn(accent).ratio < 4.5) {
    const readable = (c: string) => bestOn(c).ratio >= 4.5;
    const towardWhite = stepToward(accent, WHITE, readable);
    const towardInk = stepToward(accent, INK, readable);
    fill = towardWhite.steps < towardInk.steps ? towardWhite.color : towardInk.color;
  }

  const toward = (target: string, need: number, surfaces: string[]) => {
    for (let i = 0; i <= 100; i++) {
      const c = mix(accent, target, i / 100);
      if (surfaces.every((s) => contrast(c, s) >= need)) return c;
    }
    return target;
  };

  const on = bestOn(fill).on;
  // Away from the on-colour: toward ink under white text, toward white under ink text, so contrast only goes
  // up. A fill that already sits next to that extreme (#1a1a1a under white) would not visibly change, so
  // then the step goes the other way, only as far as 4.5:1 allows.
  const away = on === WHITE ? INK : WHITE;
  const press = (t: number) => {
    const far = mix(fill, away, t);
    if (contrast(far, fill) >= 1.05) return far;
    const near = mix(fill, on, t);
    return contrast(near, on) >= 4.5 ? near : far;
  };

  return {
    accent,
    fill,
    hover: press(0.08),
    pressed: press(0.16),
    on,
    adjusted: fill !== accent,
    ink: toward(INK, 4.5, [SHEET, DESK]),
    onDark: toward(WHITE, 3, [ROOM, TILE]),
  };
}

/** Style object for a page's wrapper element: sets the six tokens the primitives read. */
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
