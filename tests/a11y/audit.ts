import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { save } from "./lib";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

/** Runs axe on the current page state, writes axe-<name>.json and returns the report. */
export async function axe(page: Page, name: string) {
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const pick = (v: (typeof r.violations)[number]) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    helpUrl: v.helpUrl,
    wcag: v.tags.filter((t) => /^wcag\d|^best/.test(t)),
    nodes: v.nodes.map((n) => ({ target: n.target.join(" "), html: n.html.slice(0, 240), summary: n.failureSummary?.split("\n").slice(0, 3).join(" | ") })),
  });
  const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 } as Record<string, number>;
  for (const v of r.violations) counts[v.impact ?? "minor"] = (counts[v.impact ?? "minor"] ?? 0) + 1;
  const out = {
    name,
    url: page.url(),
    title: await page.title(),
    command: "node_modules/.bin/playwright test -c tests/a11y/playwright.config.ts",
    engine: `axe-core ${r.testEngine.version}`,
    tags: TAGS,
    violationRuleCounts: counts,
    seriousOrCritical: (counts.critical ?? 0) + (counts.serious ?? 0),
    passes: r.passes.length,
    violations: r.violations.map(pick),
    needsReview: r.incomplete.map(pick),
  };
  save(`axe-${name}.json`, out);
  return out;
}

export async function ariaSnap(page: Page, name: string) {
  save(`aria-${name}.yml`, await page.locator("body").ariaSnapshot());
}

/** Measures text contrast of everything visible; returns failures against WCAG 1.4.3. */
export async function contrast(page: Page, name: string) {
  const res = await page.evaluate(() => {
    type RGBA = [number, number, number, number];
    const cv = document.createElement("canvas");
    cv.width = cv.height = 1;
    const cx = cv.getContext("2d", { willReadFrequently: true })!;
    const parse = (s: string): RGBA => {
      let m = s.match(/^rgba?\(([^)]+)\)$/);
      if (m) {
        const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number);
        return [p[0]!, p[1]!, p[2]!, p[3] ?? 1];
      }
      m = s.match(/^color\(srgb ([^)]+)\)$/);
      if (m) {
        const p = m[1]!.split(/[ /]+/).filter(Boolean).map(Number);
        return [p[0]! * 255, p[1]! * 255, p[2]! * 255, p[3] ?? 1];
      }
      cx.clearRect(0, 0, 1, 1);
      cx.fillStyle = "#000";
      cx.fillStyle = s;
      cx.fillRect(0, 0, 1, 1);
      const d = cx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const over = (top: RGBA, bottom: RGBA): RGBA => {
      const a = top[3] + bottom[3] * (1 - top[3]);
      if (a === 0) return [0, 0, 0, 0];
      const c = (i: number) => (top[i]! * top[3] + bottom[i]! * bottom[3] * (1 - top[3])) / a;
      return [c(0), c(1), c(2), a];
    };
    const lum = ([r, g, b]: RGBA) => {
      const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a: RGBA, b: RGBA) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi! + 0.05) / (lo! + 0.05);
    };
    const bgOf = (el: Element): { c: RGBA; unknown: boolean } => {
      const layers: RGBA[] = [];
      let unknown = false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.backgroundImage !== "none") unknown = true;
        const c = parse(cs.backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] >= 1) break;
      }
      let acc: RGBA = [255, 255, 255, 1];
      for (const l of layers.reverse()) acc = over(l, acc);
      return { c: acc, unknown };
    };
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
      }
      return true;
    };
    const sel = (el: Element) => el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") + (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 4).join(".") : "");
    const seen = new Set<string>();
    const fails: object[] = [];
    let checked = 0;
    const check = (el: Element, text: string, color: RGBA, kind: string) => {
      const cs = getComputedStyle(el);
      const bg = bgOf(el);
      const fg = over(color, bg.c);
      const size = parseFloat(cs.fontSize);
      const bold = Number(cs.fontWeight) >= 700;
      const large = size >= 24 || (size >= 18.66 && bold);
      const need = large ? 3 : 4.5;
      const r = ratio(fg, bg.c);
      checked++;
      if (r < need - 0.005) {
        const key = sel(el) + text.slice(0, 30);
        if (seen.has(key)) return;
        seen.add(key);
        fails.push({ kind, selector: sel(el), text: text.slice(0, 60), ratio: Math.round(r * 100) / 100, need, fontPx: size, fg: `rgb(${fg.slice(0, 3).map(Math.round)})`, bg: `rgb(${bg.c.slice(0, 3).map(Math.round)})`, bgUncertain: bg.unknown });
      }
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent ?? "").trim();
      const el = n.parentElement;
      if (!text || !el || ["SCRIPT", "STYLE", "NOSCRIPT"].includes(el.tagName) || !visible(el)) continue;
      if ((el as HTMLButtonElement).disabled || el.closest("button:disabled")) continue;
      check(el, text, parse(getComputedStyle(el).color), "text");
    }
    document.querySelectorAll("input[placeholder],textarea[placeholder]").forEach((el) => {
      if (!visible(el)) return;
      const ph = parse(getComputedStyle(el, "::placeholder").color);
      check(el, (el as HTMLInputElement).placeholder, ph, "placeholder");
    });
    return { checked, failures: fails };
  });
  save(`contrast-${name}.json`, { name, ...res });
  return res;
}

/** Targets smaller than 24x24 CSS px that fail the WCAG 2.5.8 spacing exception. */
export async function targets(page: Page, name: string) {
  const res = await page.evaluate(() => {
    const SEL = "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[tabindex]:not([tabindex='-1'])";
    const els = [...document.querySelectorAll(SEL)].filter((e) => {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && !(e as HTMLInputElement).disabled;
    });
    const boxes = els.map((e) => ({ e, r: e.getBoundingClientRect() }));
    const out: object[] = [];
    for (const { e, r } of boxes) {
      if (r.width >= 24 && r.height >= 24) continue;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const clash = boxes.some(({ e: o, r: q }) => {
        if (o === e || o.contains(e) || e.contains(o)) return false;
        const dx = Math.max(q.left - cx, 0, cx - q.right);
        const dy = Math.max(q.top - cy, 0, cy - q.bottom);
        return Math.hypot(dx, dy) < 12;
      });
      if (!clash) continue;
      const inline = getComputedStyle(e).display === "inline" && !!e.closest("p,li,span,div")?.textContent && (e.parentElement?.textContent ?? "").length > (e.textContent ?? "").length + 10;
      out.push({ tag: e.tagName.toLowerCase(), name: (e.getAttribute("aria-label") || e.textContent || (e as HTMLInputElement).type || "").trim().slice(0, 40), w: Math.round(r.width), h: Math.round(r.height), inlineInSentence: inline });
    }
    return { total: els.length, undersizedAndCrowded: out };
  });
  save(`targets-${name}.json`, { name, ...res });
  return res;
}

/** Tabs through the page, recording each stop: name, visibility of the focus ring and its contrast. */
export async function focusAudit(page: Page, name: string, max = 40) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const stops: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const s = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return { body: true };
      type RGBA = [number, number, number, number];
      const cv = document.createElement("canvas");
      cv.width = cv.height = 1;
      const cx = cv.getContext("2d", { willReadFrequently: true })!;
      const parse = (s: string): RGBA => {
        cx.clearRect(0, 0, 1, 1);
        cx.fillStyle = "#000";
        cx.fillStyle = s;
        cx.fillRect(0, 0, 1, 1);
        const d = cx.getImageData(0, 0, 1, 1).data;
        return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
      };
      const lum = ([r, g, b]: RGBA) => {
        const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const bgBehind = (n: Element | null): RGBA => {
        for (; n; n = n.parentElement) {
          const c = parse(getComputedStyle(n).backgroundColor);
          if (c[3] >= 0.99) return c;
        }
        return [255, 255, 255, 1];
      };
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const ow = parseFloat(cs.outlineWidth);
      const hasOutline = cs.outlineStyle !== "none" && ow > 0;
      const bg = bgBehind(el.parentElement);
      const oc = parse(cs.outlineColor);
      const [hi, lo] = [lum(oc), lum(bg)].sort((a, b) => b - a);
      const lab = el.getAttribute("aria-label") || (el as HTMLInputElement).labels?.[0]?.textContent || el.textContent || el.getAttribute("placeholder") || "";
      return {
        tag: el.tagName.toLowerCase(),
        name: lab.trim().replace(/\s+/g, " ").slice(0, 50),
        inViewport: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
        outline: hasOutline ? `${cs.outlineStyle} ${ow}px` : "none",
        boxShadow: cs.boxShadow === "none" ? "none" : "yes",
        ringContrast: hasOutline ? Math.round(((hi! + 0.05) / (lo! + 0.05)) * 100) / 100 : null,
        ringRgb: hasOutline ? `rgb(${oc.slice(0, 3).map(Math.round)})` : null,
        behindRgb: `rgb(${bg.slice(0, 3).map(Math.round)})`,
      };
    });
    if ((s as { body?: boolean }).body) {
      stops.push({ i, body: true });
      break;
    }
    const key = JSON.stringify([s.tag, s.name]);
    if (seen.has(key) && i > 3) {
      stops.push({ i, wrapped: true, ...s });
      break;
    }
    seen.add(key);
    stops.push({ i, ...s });
  }
  save(`focus-${name}.json`, { name, stops });
  return stops;
}

/** Runs axe, the ARIA snapshot, and the contrast and target-size checks, then a focus audit of `tabs` stops when `tabs` is given. */
export async function auditPage(page: Page, name: string, tabs?: number) {
  await axe(page, name);
  await ariaSnap(page, name);
  await contrast(page, name);
  await targets(page, name);
  if (tabs !== undefined) await focusAudit(page, name, tabs);
}
