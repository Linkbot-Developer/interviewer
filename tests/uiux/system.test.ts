import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActionBar } from "@/components/ui/action-bar";
import { contrast, deriveAccent } from "@/components/ui/accent";
import fixtures from "@/components/ui/__fixtures__/accent-derived.json";
import { DialogSheet } from "@/components/ui/dialog-sheet";
import { IconButton } from "@/components/ui/icon-button";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";

// Wave 5 (Apple-style system): the numbers in w5-f1-system.md are pinned here so a later edit cannot drift.

const css = readFileSync(path.resolve(import.meta.dirname, "../../src/app/globals.css"), "utf8");
const theme = css.slice(css.indexOf("@theme {"), css.indexOf("@theme inline"));
const root = css.slice(css.indexOf(":root {"), css.indexOf("@keyframes ui-enter"));
const token = (name: string): string => {
  const m = new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(theme);
  if (!m) throw new Error(`token --color-${name} is not a solid hex in @theme`);
  return m[1]!.toLowerCase();
};
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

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
    expect(contrast("#ffffff", token("danger"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#ffffff", "#a82015")).toBeGreaterThanOrEqual(4.5); // hover
    expect(contrast("#ffffff", "#8f1b11")).toBeGreaterThanOrEqual(4.5); // press
  });

  it("the dark room keeps its contrast: ink 4.5:1, edge and the white focus ring 3:1", () => {
    for (const bg of [token("room"), token("room-tile")]) {
      expect(contrast(token("room-ink"), bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token("room-ink-2"), bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token("room-edge"), bg)).toBeGreaterThanOrEqual(3);
      expect(contrast("#ffffff", bg)).toBeGreaterThanOrEqual(3);
    }
    // The room's primary button is a light button with dark text.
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
    // Wave 6 (owner: "make the screen full width"): the recruiter shell has no maximum width.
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
    // Brand pass: the owner asked for the same identity as linkbot-redesign. The type SCALE is unchanged; only the faces moved.
    expect(theme).toMatch(/--font-sans:\s*var\(--font-ui\), ui-sans-serif, system-ui/);
    expect(theme).toMatch(/--font-heading:\s*var\(--font-display\)/);
    expect(theme).toMatch(/--font-editorial:\s*var\(--font-serif\)/);
    const layout = readFileSync(path.resolve(import.meta.dirname, "../../src/app/layout.tsx"), "utf8");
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

describe("PageShell", () => {
  it.each(["fill", "narrow", "reading", "wide"] as const)("renders the %s container", (w) => {
    expect(html(h(PageShell, { width: w, children: "x" }))).toContain(`ui-shell ui-shell-${w}`);
  });
  it("defaults to fill (the full window) and can be the main element", () => {
    expect(html(h(PageShell, { children: "x" }))).toContain("ui-shell-fill");
    expect(html(h(PageShell, { as: "main", children: "x" }))).toMatch(/^<main /);
  });
});

describe("full width (wave 6): the recruiter shell has no maximum width", () => {
  const layout = readFileSync(path.resolve(import.meta.dirname, "../../src/app/dashboard/layout.tsx"), "utf8");
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
  };

  it("the dashboard layout caps nothing: header, setup notes and main share one fluid gutter and the .ui-app scope", () => {
    expect(layout).not.toMatch(/max-w-(?!\[120px\])/); // only the logo image is bounded (120px)
    expect(layout).not.toMatch(/\bmx-auto\b/);
    expect(layout.match(/ui-gutter/g)?.length).toBe(3);
    expect(layout).toContain('className="ui-app min-h-dvh"');
  });

  it("inside .ui-app no shell width has a max-width and none is centred", () => {
    expect(rule(".ui-app .ui-shell")).toMatch(/margin-inline:\s*0/);
    expect(rule(".ui-app .ui-shell-reading,\n  .ui-app .ui-shell-wide,\n  .ui-app .ui-shell-fill")).toMatch(/max-width:\s*none/);
  });

  it("the gutter steps 1.5, 2 and 3 rem at 40rem and 64rem; the sticky action bar has no cap either", () => {
    expect(css).toMatch(/\.ui-gutter\s*\{\s*--gutter:\s*var\(--space-5\);\s*padding-inline:\s*var\(--gutter\);/);
    expect(css).toMatch(/@media \(min-width: 40rem\)\s*\{\s*\.ui-gutter\s*\{\s*--gutter:\s*var\(--space-6\)/);
    expect(css).toMatch(/@media \(min-width: 64rem\)\s*\{\s*\.ui-gutter\s*\{\s*--gutter:\s*var\(--space-7\)/);
    expect(rule(".ui-actionbar-inner")).not.toMatch(/max-width/);
  });

  it("in the app the action bar runs under the gutters to both window edges, with its content on the page columns", () => {
    expect(rule(".ui-app .ui-actionbar")).toMatch(/margin-inline:\s*calc\(-1 \* var\(--gutter\)\)/);
    expect(rule(".ui-app .ui-actionbar-inner")).toMatch(/padding-inline:\s*var\(--gutter\)/);
    expect(readFileSync(path.resolve(import.meta.dirname, "../../src/app/dashboard/layout.tsx"), "utf8")).toContain("has-[.ui-actionbar]:pb-0");
  });

  it("the width helpers exist: prose and form measures, fill, cards, split, main-aside, sticky", () => {
    expect(rule(".ui-measure-prose")).toContain("max-width: var(--measure-reading)");
    expect(rule(".ui-measure-form")).toContain("max-width: var(--measure-narrow)");
    expect(rule(".ui-fill")).toMatch(/width:\s*100%/);
    expect(rule(".ui-tiles")).toContain("repeat(auto-fill, minmax(min(100%, 20rem), 1fr))");
    expect(css).toMatch(/@media \(min-width: 64rem\)\s*\{\s*\.ui-split\s*\{[^}]*3fr[^}]*2fr/);
    expect(css).toMatch(/@media \(min-width: 80rem\)\s*\{\s*\.ui-main-aside\s*\{[^}]*var\(--split-aside\)/);
    expect(css).toMatch(/@media \(min-width: 80rem\)\s*\{\s*\.ui-main-aside-media\s*\{[^}]*6fr[^}]*24rem, 5fr/);
    expect(css).toMatch(/@media \(min-width: 80rem\)\s*\{\s*\.ui-sticky\s*\{[^}]*position:\s*sticky/);
  });

  it("the candidate side keeps its centred 40 rem column (outside .ui-app)", () => {
    expect(rule(".ui-shell-narrow")).toContain("max-width: calc(var(--measure-narrow)");
    expect(rule(".ui-shell")).toMatch(/margin-inline:\s*auto/);
  });
});

describe("PageHeader", () => {
  it("is an h1 in title2, with an optional back link that names the place, a subtitle and one action", () => {
    const out = html(
      h(PageHeader, { title: "Users", back: { href: "/dashboard/settings", label: "Settings" }, subtitle: "Who can sign in.", action: h("button", null, "Add person") }),
    );
    expect(out).toMatch(/<h1 class="text-title2[^"]*">Users<\/h1>/);
    expect(out).toContain('href="/dashboard/settings"');
    expect(out).toContain("Back to Settings");
    expect(out).toContain("Who can sign in.");
    expect(out).toContain("Add person");
  });
  it("is just the title when nothing else is given", () => {
    const out = html(h(PageHeader, { title: "Dashboard" }));
    expect(out).toContain("Dashboard");
    expect(out).not.toContain("Back to");
    expect(out).not.toContain("<p");
  });
});

describe("IconButton", () => {
  it("has an accessible name from `label`, is a type=button, and is 44px round by class", () => {
    const out = html(h(IconButton, { icon: "x", label: "Close" }));
    expect(out).toContain('aria-label="Close"');
    expect(out).toContain('type="button"');
    expect(out).toContain("ui-icon-btn");
  });
  it("is aria-disabled, not natively disabled, when disabled", () => {
    const out = html(h(IconButton, { icon: "x", label: "Close", disabled: true }));
    expect(out).toContain('aria-disabled="true"');
    expect(out).not.toMatch(/\sdisabled=""/);
  });
  it("does not run onClick while disabled", () => {
    let calls = 0;
    const el = IconButton({ icon: "x", label: "Close", disabled: true, onClick: () => void calls++ }) as { props: { onClick: (e: { preventDefault(): void }) => void } };
    el.props.onClick({ preventDefault() {} });
    expect(calls).toBe(0);
  });
});

describe("DialogSheet (markup contract; focus and Esc run in the browser)", () => {
  const out = html(h(DialogSheet, { open: false, onClose: () => {}, title: "Invite", description: "Pick people.", footer: h("button", null, "Send"), children: "body" }));
  it("is a native dialog named by its h2 and described", () => {
    expect(out).toMatch(/^<dialog /);
    expect(out).toMatch(/aria-labelledby="([^"]+)"/);
    const id = /aria-labelledby="([^"]+)"/.exec(out)![1];
    expect(out).toContain(`<h2 id="${id}"`);
    expect(out).toMatch(/aria-describedby="/);
  });
  it("has a Close button, the body and the footer", () => {
    expect(out).toContain('aria-label="Close"');
    expect(out).toContain("body");
    expect(out).toContain("Send");
  });
  it("is centred on wide screens: .ui-dialog restores margin:auto that the Tailwind preflight removes", () => {
    const block = /\.ui-dialog \{([^}]*)\}/.exec(css)![1];
    expect(block).toMatch(/(^|;|\s)margin:\s*auto\s*;/);
  });
});

describe("ActionBar", () => {
  it("is a labelled region with the status text and the action", () => {
    const out = html(h(ActionBar, { action: h("button", null, "Save"), children: "Saved 14:32" }));
    expect(out).toContain('role="region"');
    expect(out).toContain('aria-label="Actions"');
    expect(out).toContain("Saved 14:32");
    expect(out).toContain("Save");
    expect(out).toContain("ui-actionbar");
  });
});

// ---- r1 w5-f1 S1: the quiet button keeps 4.5:1 while the pointer is on it, for any agency accent ----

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
  const accents = [
    ...Object.keys(fixtures),
    // common brand colours that sit near the margin
    "#e8590c", "#0e8f6a", "#c2185b", "#7c4dff", "#f59f00", "#1c7ed6",
  ];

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

// ---- r1 w5-f1 N1 and the alias cleanup ----

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|css)$/.test(f) ? [p] : [];
  });
const SRC = path.resolve(import.meta.dirname, "../../src");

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
