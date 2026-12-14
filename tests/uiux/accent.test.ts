import { describe, expect, it } from "vitest";
import fixtures from "@/components/ui/__fixtures__/accent-derived.json";
import { DEFAULT_ACCENT, accentStyle, contrast, deriveAccent } from "@/components/ui/accent";

// Surfaces from DESIGN.md. The fixtures come from tools/contrast.py (the reference algorithm).
const SHEET = "#fcfcfb";
const DESK = "#e9ecef";
const ROOM = "#0f1217";
const TILE = "#1a1e26";

type Fixture = { accent: string; fill: string; adjusted: boolean; on: string; ink: string; on_dark: string };
const table = fixtures as Record<string, Fixture>;

describe("deriveAccent: reference fixtures", () => {
  it("covers the ten colours of the direction (default, six common, four that failed the old rule)", () => {
    expect(Object.keys(table).sort()).toEqual(
      ["#0f5c6e", "#2f5bea", "#f5d90a", "#1a1a1a", "#0d9488", "#e11d48", "#0284c7", "#8b5cf6", "#6366f1", "#808080"].sort(),
    );
  });

  for (const [accent, want] of Object.entries(table)) {
    it(`${accent}: fill, on, adjusted, ink and onDark equal the reference`, () => {
      const got = deriveAccent(accent);
      expect(got).toMatchObject({ accent, fill: want.fill, on: want.on, adjusted: want.adjusted, ink: want.ink, onDark: want.on_dark });
    });
  }

  it("flags exactly the four colours that needed a nudge", () => {
    const adjusted = Object.keys(table).filter((a) => deriveAccent(a).adjusted).sort();
    expect(adjusted).toEqual(["#0284c7", "#6366f1", "#808080", "#8b5cf6"]);
  });
});

describe("deriveAccent: contrast guarantees over a sweep", () => {
  // Deterministic sweep: a fixed linear congruential generator, no Math.random.
  const colours: string[] = [];
  let seed = 20261214;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let i = 0; i < 200; i++) colours.push("#" + (next() >>> 8).toString(16).padStart(6, "0"));
  // The extremes and the luminance band where neither ink nor white reaches 4.5:1.
  colours.push("#000000", "#ffffff", "#767676", "#777777", "#808080", "#0284c7");

  it("on-colour reaches 4.5:1 on the fill", () => {
    const bad = colours.filter((c) => {
      const t = deriveAccent(c);
      return contrast(t.on, t.fill) < 4.5;
    });
    expect(bad).toEqual([]);
  });

  it("hover and pressed keep the on-colour at 4.5:1 over the sweep and all ten fixtures (r1 M3)", () => {
    const bad = [...colours, ...Object.keys(table)].filter((c) => {
      const t = deriveAccent(c);
      return contrast(t.on, t.hover) < 4.5 || contrast(t.on, t.pressed) < 4.5;
    });
    expect(bad).toEqual([]);
  });

  it("hover and pressed visibly differ from the fill and from each other for all ten fixtures, including #1a1a1a and #f5d90a", () => {
    for (const c of Object.keys(table)) {
      const t = deriveAccent(c);
      expect(contrast(t.hover, t.fill), c).toBeGreaterThanOrEqual(1.04);
      expect(t.pressed, c).not.toBe(t.hover);
    }
  });

  it("when the fill is darker or lighter under its on-colour, the step goes away from it (contrast rises)", () => {
    for (const c of ["#8b5cf6", "#6366f1", "#e11d48", "#0d9488"]) {
      const t = deriveAccent(c);
      expect(contrast(t.on, t.hover), c).toBeGreaterThan(contrast(t.on, t.fill));
      expect(contrast(t.on, t.pressed), c).toBeGreaterThan(contrast(t.on, t.hover));
    }
  });

  it("ink reaches 4.5:1 on sheet and desk", () => {
    const bad = colours.filter((c) => {
      const t = deriveAccent(c);
      return contrast(t.ink, SHEET) < 4.5 || contrast(t.ink, DESK) < 4.5;
    });
    expect(bad).toEqual([]);
  });

  it("onDark reaches 3:1 on room and room tile", () => {
    const bad = colours.filter((c) => {
      const t = deriveAccent(c);
      return contrast(t.onDark, ROOM) < 3 || contrast(t.onDark, TILE) < 3;
    });
    expect(bad).toEqual([]);
  });

  it("leaves a colour alone when its on-colour already reads, and says so", () => {
    const t = deriveAccent("#2f5bea");
    expect(t.fill).toBe("#2f5bea");
    expect(t.adjusted).toBe(false);
  });
});

describe("deriveAccent: input handling", () => {
  const fromDefault = deriveAccent(DEFAULT_ACCENT);

  it.each(["", "red", "#12", "#12345", "#1234567", "#gggggg", "rgb(1,2,3)", " "])("derives from the default for %j", (bad) => {
    expect(deriveAccent(bad)).toEqual(fromDefault);
  });

  it("derives from the default for a non-string value", () => {
    expect(deriveAccent(undefined as unknown as string)).toEqual(fromDefault);
    expect(deriveAccent(null as unknown as string)).toEqual(fromDefault);
  });

  it("accepts upper case, surrounding space and a missing #", () => {
    expect(deriveAccent("#2F5BEA")).toEqual(deriveAccent("#2f5bea"));
    expect(deriveAccent("  2f5bea ")).toEqual(deriveAccent("#2f5bea"));
  });

  it("reports the default accent for the default", () => {
    expect(fromDefault.accent).toBe("#2f67e0"); // the Linkbot blue-fill (wave 6 brand pass)
    expect(fromDefault.adjusted).toBe(false);
  });
});

describe("the :root defaults in globals.css", () => {
  it("equal the derived tokens of the default accent", async () => {
    const css = (await import("node:fs")).readFileSync("src/app/globals.css", "utf8");
    const root = css.slice(css.indexOf(":root {"));
    const t = deriveAccent(DEFAULT_ACCENT);
    for (const [name, value] of [["--accent-fill", t.fill], ["--accent-hover", t.hover], ["--accent-pressed", t.pressed], ["--on-accent", t.on], ["--accent-ink", t.ink], ["--accent-on-dark", t.onDark]] as const) {
      expect(root, name).toContain(`${name}: ${value};`);
    }
  });
});

describe("accentStyle", () => {
  it("returns the six custom properties the primitives read", () => {
    const t = deriveAccent("#8b5cf6");
    expect(accentStyle("#8b5cf6")).toEqual({
      "--accent-fill": t.fill,
      "--accent-hover": t.hover,
      "--accent-pressed": t.pressed,
      "--on-accent": t.on,
      "--accent-ink": t.ink,
      "--accent-on-dark": t.onDark,
    });
  });

  it("falls back to the default accent for invalid input", () => {
    expect(accentStyle("nope")).toEqual(accentStyle(DEFAULT_ACCENT));
  });
});
