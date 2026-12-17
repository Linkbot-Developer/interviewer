import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { fakeSpeechRecognition, say } from "../../e2e/fake-speech";

export const ROOT = process.cwd();
export const ART = path.join(ROOT, ".mission/prod-ready/artifacts", process.env.A11Y_OUT ?? "a11y"); // wave 2 uses A11Y_OUT=a11y-wave2
fs.mkdirSync(ART, { recursive: true });

export const EMAIL = "qa@example.com";
export const PASSWORD = "mission-test-password-1";

export type Seed = { jobId: string; draftJobId?: string; invites: Record<string, { name: string; link: string }> };
export const SEED_FILE = path.join(ART, "seed.json");
export const readSeed = (): Seed => JSON.parse(fs.readFileSync(SEED_FILE, "utf8"));
export const writeSeed = (s: Seed) => fs.writeFileSync(SEED_FILE, JSON.stringify(s, null, 2));

export const save = (name: string, data: unknown) => fs.writeFileSync(path.join(ART, name), typeof data === "string" ? data : JSON.stringify(data, null, 2));

/** Records every change inside a live region (aria-live, role=status/alert/log) so announcement volume can be counted. */
export const LIVE_LOG_SCRIPT = `
(() => {
  const SEL = '[aria-live]:not([aria-live=off]),[role=status],[role=alert],[role=log]';
  window.__live = [];
  const note = (el, type) => window.__live.push({ t: Math.round(performance.now()), region: el.getAttribute('role') || 'aria-live=' + el.getAttribute('aria-live'), text: (el.textContent || '').slice(0, 140), type });
  const start = () => new MutationObserver((muts) => {
    for (const m of muts) {
      const base = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      const reg = base && base.closest && base.closest(SEL);
      if (reg) note(reg, m.type);
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches && n.matches(SEL)) note(n, 'added');
        else if (n.querySelectorAll) n.querySelectorAll(SEL).forEach((r) => note(r, 'added-inside'));
      }
    }
  }).observe(document, { subtree: true, childList: true, characterData: true });
  start();
})();
`;

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

/** Runs axe on the current page state and writes <name>.json. Returns counts. */
export async function axe(page: Page, name: string, opts: { exclude?: string[]; url?: string } = {}) {
  let b = new AxeBuilder({ page }).withTags(TAGS);
  for (const e of opts.exclude ?? []) b = b.exclude(e);
  const r = await b.analyze();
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
    url: opts.url ?? page.url(),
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

// The app rate-limits sign-ins (8 per window per IP, stored in the database), so sign in once
// and reuse the session cookie for every later recruiter context.
const AUTH = path.join(ART, ".auth.json");
export async function login(page: Page) {
  if (fs.existsSync(AUTH)) {
    await page.context().addCookies(JSON.parse(fs.readFileSync(AUTH, "utf8")).cookies);
    await page.goto("/dashboard");
    if (!page.url().includes("/login")) return;
  }
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/dashboard**");
  await page.context().storageState({ path: AUTH });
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
      if ((el as HTMLButtonElement).disabled || el.closest("button:disabled")) continue; // disabled controls are exempt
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
      // 24px circle centred on the target must not touch any other target's box
      const clash = boxes.some(({ e: o, r: q }) => {
        if (o === e || o.contains(e) || e.contains(o)) return false;
        const dx = Math.max(q.left - cx, 0, cx - q.right);
        const dy = Math.max(q.top - cy, 0, cy - q.bottom);
        return Math.hypot(dx, dy) < 12;
      });
      const inline = getComputedStyle(e).display === "inline" && !!e.closest("p,li,span,div")?.textContent && (e.parentElement?.textContent ?? "").length > (e.textContent ?? "").length + 10;
      if (clash || !inline) {
        if (!clash && inline) continue;
      }
      if (!clash) continue; // meets the spacing exception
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

export const activeDescription = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return "BODY (focus lost)";
    return `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40)}"`;
  });

export async function createInvite(page: Page, jobId: string, name: string, email: string, timeFactor?: string) {
  await page.goto(`/dashboard/jobs/${jobId}`);
  // w5: the invite panel is a modal dialog opened by the one "Invite" button.
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await page.getByLabel("Candidate name").fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
  // Adjustments sit in a closed disclosure on each person's row: open it before using its controls.
  await page.locator("summary").filter({ hasText: /^Adjustments for / }).first().click();
  if (timeFactor) await page.getByLabel("Extra time").selectOption(timeFactor); // wave 3 builds only
  await page.getByRole("button", { name: "Create link" }).click();
  const box = page.getByLabel(/^Interview link for /).first();
  await box.waitFor();
  return box.inputValue();
}

export const ANSWER =
  "In my last role I led a small team through a difficult migration. I broke the work into stages, agreed clear owners, measured the results every week and adjusted when something slipped. The outcome was a calmer release and fewer incidents, and I would handle it the same way again.";

/**
 * A fresh browser context with the live-region log. The candidate room is voice only, so it also has Chrome's fake camera and
 * microphone (launch flags in playwright.config.ts) and e2e/fake-speech.ts in place of speech recognition.
 * `blockMic` makes getUserMedia fail as a denied permission does. `noSpeech` leaves the browser without speech recognition.
 */
export async function fresh(browser: Browser, opts: BrowserContextOptions & { blockMic?: boolean; noSpeech?: boolean } = {}) {
  const { blockMic, noSpeech, ...options } = opts;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ["camera", "microphone"], ...options });
  await context.addInitScript({ content: LIVE_LOG_SCRIPT });
  if (blockMic) await context.addInitScript({ content: "navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));" });
  if (noSpeech) await context.addInitScript({ content: "delete window.SpeechRecognition; delete window.webkitSpeechRecognition;" });
  else await context.addInitScript(fakeSpeechRecognition);
  return { context, page: await context.newPage() };
}

const turnOffSound = (page: Page) => page.getByRole("button", { name: "Turn sound off" }).click();

/** Lobby to room: consent, camera and microphone, join. Sound goes off so each question shows as a caption at once: headless Chrome has no voice to play. */
export async function joinVoice(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await page.getByRole("button", { name: "Join interview" }).click();
  await turnOffSound(page);
}

/** After a reload, or in a second browser, the open interview needs a click to reopen the microphone. Ends in the room with sound off. */
export async function rejoin(page: Page) {
  await page.getByRole("button", { name: "Rejoin interview" }).click();
  await turnOffSound(page);
}

/** Speaks the answer and waits for the turn request the room sends after its 2.5 s end-of-speech pause. */
export async function sendAnswer(page: Page, text: string) {
  const turn = page.waitForResponse((r) => r.url().endsWith("/api/interview/turn") && r.request().method() === "POST");
  await say(page, text);
  await (await turn).finished();
}

/** Candidate pages are voice only: no answer box, and no control that offers typing. Soft, so the rest of the audit still runs. */
export async function expectNoTypingUi(page: Page) {
  await expect.soft(page.locator("textarea")).toHaveCount(0);
  await expect.soft(page.getByRole("button", { name: /text-only|by typing|Type instead/i })).toHaveCount(0);
}

/** Speaks answers until the closing screen appears. Returns the number of answers given. */
export async function finishInterview(page: Page, max = 30) {
  let n = 0;
  for (; n < max; n++) {
    const state = await page
      .waitForFunction(() => {
        if (document.body.innerText.includes("What happens next")) return "closed";
        const st = [...document.querySelectorAll("[role=status]")].map((e) => e.textContent).join(" ");
        return /Your turn/.test(st) ? "turn" : false;
      }, null, { timeout: 60_000 })
      .then((h) => h.jsonValue());
    if (state === "closed") break;
    await sendAnswer(page, ANSWER);
  }
  return n;
}

/**
 * Notes, Details, Activity and Data and deletion on the review page are closed disclosures (Wave 5):
 * a control inside one cannot be clicked or focused until it is opened. Opens it once; safe to call again.
 */
export async function openDisclosure(page: Page, name: string) {
  const summary = page.locator("details > summary").filter({ hasText: name }).first();
  const isOpen = await summary.evaluate((el) => (el.parentElement as HTMLDetailsElement).open);
  if (!isOpen) await summary.click();
}

/** w5: the guide editor opens one round at a time (opening one closes the others). Opens round `n` (1-based); safe to call again. */
export async function openRound(page: Page, n: number) {
  const round = page.locator(`li#round-${n}`);
  const open = await round.locator("details").first().evaluate((el) => (el as HTMLDetailsElement).open);
  if (!open) await round.locator("summary").first().click();
}
