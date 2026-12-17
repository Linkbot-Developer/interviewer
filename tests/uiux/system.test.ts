import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contrast, deriveAccent } from "@/components/ui/accent";
import fixtures from "@/components/ui/__fixtures__/accent-derived.json";
import { readSource, REPO_ROOT } from "./read-source";

const css = readSource("src/app/globals.css");
const theme = css.slice(css.indexOf("@theme {"), css.indexOf("@theme inline"));
const root = css.slice(css.indexOf(":root {"), css.indexOf("@keyframes ui-enter"));
const token = (name: string): string => {
  const m = new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(theme);
  if (!m) throw new Error(`token --color-${name} is not a solid hex in @theme`);
  return m[1]!.toLowerCase();
};

describe("colour tokens: every foreground and background pair passes", () => {
  const surfaces = ["sheet", "desk"] as const;

  it("is the Linkbot palette: navy ink on warm paper, white surfaces (wave 6 brand pass, .mission/BRAND-LINKBOT.md)", () => {
    expect(token("ink")).toBe("#1e212e");
    expect(token("sheet")).toBe("#ffffff");
    expect(token("desk")).toBe("#f3eee3");
    expect(token("canvas")).toBe("#f3eee3");
    expect(token("surface")).toBe("#ffffff");
  });

  it.each(["ink", "ink-2", "ink-3"])("text %s reaches 4.5:1 on surface, canvas and the tint", (name) => {
    for (const bg of [...surfaces.map(token), token("tint"), token("field-disabled")]) {
      expect(contrast(token(name), bg), `${name} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(["ok", "attn", "problem", "info"])("status %s text reaches 4.5:1 on surface, canvas and its own tint", (name) => {
    for (const bg of [...surfaces.map(token), token(`${name}-bg`)]) {
      expect(contrast(token(name), bg), `${name} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(token("ink"), token(`${name}-bg`))).toBeGreaterThanOrEqual(4.5);
  });

  it("an operable boundary (edge) reaches 3:1 on surface and canvas", () => {
    for (const bg of surfaces.map(token)) expect(contrast(token("edge"), bg)).toBeGreaterThanOrEqual(3);
  });

  it("the ink ring of a selected segment reaches 3:1 on the track", () => {
    expect(contrast(token("ink"), token("tint"))).toBeGreaterThanOrEqual(3);
  });

  it("the danger fill carries white text at 4.5:1", () => {
    const dangerHover = "#a82015";
    const dangerPress = "#8f1b11";
    for (const fill of [token("danger"), dangerHover, dangerPress]) expect(contrast("#ffffff", fill), fill).toBeGreaterThanOrEqual(4.5);
  });

  it("the dark room keeps its contrast: ink 4.5:1, edge and the white focus ring 3:1", () => {
    for (const bg of [token("room"), token("room-tile")]) {
      expect(contrast(token("room-ink"), bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token("room-ink-2"), bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token("room-edge"), bg)).toBeGreaterThanOrEqual(3);
      expect(contrast("#ffffff", bg)).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(token("ink"), token("room-btn"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("room-btn"), token("room"))).toBeGreaterThanOrEqual(3);
  });
});

describe("the numbers of the system", () => {
  it("spacing is 4 8 12 16 24 32 48 64 px in rem", () => {
    const want = ["0.25rem", "0.5rem", "0.75rem", "1rem", "1.5rem", "2rem", "3rem", "4rem"];
    want.forEach((v, i) => expect(root).toContain(`--space-${i + 1}: ${v};`));
  });

  it("one radius per role: control 10, card 16, sheet 20, pill 999", () => {
    expect(theme).toContain("--radius-control: 10px;");
    expect(theme).toContain("--radius-card: 16px;");
    expect(theme).toContain("--radius-sheet: 20px;");
    expect(theme).toContain("--radius-pill: 999px;");
  });

  it("control heights 44 and 36 px; the only measures are 40 rem (forms) and 46 rem (text): no 64 rem shell width", () => {
    expect(root).toContain("--control-h: 2.75rem;");
    expect(root).toContain("--control-h-compact: 2.25rem;");
    expect(root).toContain("--measure-narrow: 40rem;");
    expect(root).toContain("--measure-reading: 46rem;");
    expect(root).not.toContain("--measure-wide");
  });

  it("six type utilities with size-specific tracking (negative large, zero body)", () => {
    const rule = (name: string) => new RegExp(`\\.text-${name}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
    expect(rule("caption")).toMatch(/font-size:\s*0\.8125rem/);
    expect(rule("body")).toMatch(/font-size:\s*1rem/);
    expect(rule("body")).toMatch(/letter-spacing:\s*0;/);
    expect(rule("callout")).toMatch(/font-size:\s*1\.0625rem/);
    expect(rule("title3")).toMatch(/font-size:\s*1\.25rem/);
    expect(rule("title2")).toMatch(/font-size:\s*1\.75rem/);
    expect(rule("title2")).toMatch(/letter-spacing:\s*-0\.02em/);
    expect(rule("title1")).toMatch(/font-size:\s*2\.25rem/);
    expect(rule("title1")).toMatch(/letter-spacing:\s*-0\.03em/);
  });

  it("uses the Linkbot faces (Work Sans for the UI, Plus Jakarta Sans for headings, Instrument Serif editorial) over a system fallback", () => {
    expect(theme).toMatch(/--font-sans:\s*var\(--font-ui\), ui-sans-serif, system-ui/);
    expect(theme).toMatch(/--font-heading:\s*var\(--font-display\)/);
    expect(theme).toMatch(/--font-editorial:\s*var\(--font-serif\)/);
    const layout = readSource("src/app/layout.tsx");
    expect(layout).toContain("next/font/google");
    for (const face of ["Plus_Jakarta_Sans", "Work_Sans", "Instrument_Serif"]) expect(layout).toContain(face);
    for (const v of ["--font-display", "--font-ui", "--font-serif"]) expect(layout).toContain(`"${v}"`);
    for (const t of ["title1", "title2", "title3"]) expect(css).toMatch(new RegExp(`\\.text-${t}\\s*\\{\\s*font-family:\\s*var\\(--font-heading\\)`));
  });

  it("no drop shadow on a sheet; one floating shadow for layers that float", () => {
    expect(/\.ui-sheet\s*\{[^}]*box-shadow/.test(css)).toBe(false);
    expect(root).toContain("--shadow-float: 0 8px 30px rgb(0 0 0 / 0.12);");
  });
});

describe("materials, motion and the accessibility modes", () => {
  it("the sticky bars are translucent with a solid fallback and a reduced-transparency and more-contrast mode", () => {
    expect(css).toMatch(/\.ui-bar\s*\{[^}]*rgb\(243 238 227 \/ 0\.78\)[^}]*blur\(20px\) saturate\(180%\)/s);
    expect(css).toMatch(/@supports not \(\(backdrop-filter: blur\(1px\)\)/);
    expect(css).toMatch(/@media \(prefers-reduced-transparency: reduce\)/);
    expect(css).toMatch(/@media \(prefers-contrast: more\)/);
  });

  it("press feedback is scale(0.97) in 100 ms on buttons", () => {
    expect(css).toMatch(/\.ui-btn:active\s*\{[^}]*scale\(0\.97\)[^}]*transition-duration:\s*100ms/s);
  });

  it("reduced motion removes the press transform and turns the enter animation into a fade", () => {
    const block = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(block).toContain("--ui-enter: ui-fade;");
    expect(block).toMatch(/\.ui-btn:active[^{]*\{\s*transform:\s*none/);
  });

  it("the focus ring is a 2px accent ring with a 2px gap, white in the room, and appears at once (no transition)", () => {
    expect(css).toMatch(/:focus-visible\s*\{\s*outline:\s*2px solid var\(--accent-ink\);\s*outline-offset:\s*2px;\s*\}/);
    expect(css).toMatch(/\[data-room\] :focus-visible\s*\{\s*outline-color:\s*#ffffff/);
  });

  it("the selected segment stays visible in forced colours", () => {
    expect(css).toMatch(/forced-colors: active\)\s*\{\s*\.ui-seg > input:checked \+ span\s*\{[^}]*Highlight/s);
  });
});

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
/** What `color-mix(in srgb, a pct%, b)` makes: a per-channel mix of the encoded values. */
const mix = (a: string, pct: number, b: string) => toHex(hex(a).map((v, i) => (v * pct) / 100 + (hex(b)[i]! * (100 - pct)) / 100));
/** A black overlay of the given alpha over an opaque background. */
const darken = (bg: string, alpha: number) => toHex(hex(bg).map((v) => v * (1 - alpha)));

describe("quiet button hover and press", () => {
  const state = (name: "hover" | "active") => {
    const m = new RegExp(
      `\\.ui-btn-quiet:${name}\\s*\\{\\s*background:\\s*rgb\\(0 0 0 / ([0-9.]+)\\);\\s*color:\\s*color-mix\\(in srgb, var\\(--accent-ink\\) (\\d+)%, var\\(--color-ink\\)\\);`,
    ).exec(css);
    if (!m) throw new Error(`.ui-btn-quiet:${name} must set a black overlay and a color-mix toward ink`);
    return { alpha: Number(m[1]), pct: Number(m[2]) };
  };
  const accents = [...Object.keys(fixtures), "#e8590c", "#0e8f6a", "#c2185b", "#7c4dff", "#f59f00", "#1c7ed6"];

  for (const name of ["hover", "active"] as const) {
    it(`${name}: accent-ink mixed toward ink reaches 4.5:1 on the canvas and the surface under the tint (${accents.length} accents)`, () => {
      const { alpha, pct } = state(name);
      for (const accent of accents) {
        const text = mix(deriveAccent(accent).ink, pct, token("ink"));
        for (const bg of [token("desk"), token("sheet"), token("tint")]) {
          expect(contrast(text, darken(bg, alpha)), `${accent} ${name} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
});

describe("prefers-contrast: more also hardens the controls", () => {
  const block = css.slice(css.indexOf("@media (prefers-contrast: more)"));
  it("gives buttons and icon buttons a real ink border, and chips a border in their own colour", () => {
    expect(block).toMatch(/\.ui-btn,\s*\.ui-icon-btn\s*\{\s*border:\s*1px solid var\(--color-ink\);/);
    expect(block).toMatch(/\.ui-chip\s*\{[^}]*border:\s*1px solid currentColor;/);
  });
  it("uses the room's edge colour on the dark room and a solid tint (not an overlay) for quiet hover", () => {
    expect(block).toMatch(/\.bg-room \.ui-btn[^{]*\{\s*border-color:\s*var\(--color-room-edge\);/);
    expect(block).toMatch(/\.ui-btn-quiet:hover,\s*\.ui-btn-quiet:active\s*\{\s*background:\s*var\(--color-tint\);/);
  });
});

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|css)$/.test(f) ? [p] : [];
  });
const SRC = path.join(REPO_ROOT, "src");

describe("the compact (36px) button is for the recruiter desktop only", () => {
  it("is not used anywhere on the candidate side (src/components/candidate, src/app/i)", () => {
    const files = [...walk(path.join(SRC, "components/candidate")), ...walk(path.join(SRC, "app/i"))];
    expect(files.length).toBeGreaterThan(0);
    const bad = files.filter((f) => /ui-btn-sm|size=["']sm["']|size:\s*["']sm["']/.test(readFileSync(f, "utf8")));
    expect(bad.map((f) => path.relative(SRC, f))).toEqual([]);
  });
});

describe("the Wave 3 aliases are gone", () => {
  const legacyToken = /--color-(ink-soft|ink-faint|paper|card|line|accent|on-accent|room-line|warn|warn-bg|bad|good)(?![-\w])/;
  const legacyUtility = /\b(bg|text|border|ring|outline|divide)-(ink-soft|ink-faint|paper|card|line|warn|warn-bg|bad|good|room-line)(?![-\w])/;
  const legacyClass = /className=(?:"|{`)[^"`]*(?:^|[ "`])(btn|btn-primary|btn-danger|btn-sm|field|label|card|chip|banner)(?:[ "`])/;
  it("defines no legacy token or class in globals.css", () => {
    expect(css).not.toMatch(legacyToken);
    expect(css).not.toMatch(/^\s*\.(btn|btn-primary|btn-danger|btn-sm|field|label|card|chip|banner)\b/m);
  });
  it("uses none in any component or page", () => {
    const hits = walk(SRC)
      .filter((f) => !f.endsWith("globals.css"))
      .filter((f) => {
        const s = readFileSync(f, "utf8");
        return legacyToken.test(s) || legacyUtility.test(s) || legacyClass.test(s);
      });
    expect(hits.map((f) => path.relative(SRC, f))).toEqual([]);
  });
});
