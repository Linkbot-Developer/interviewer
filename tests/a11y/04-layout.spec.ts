import fs from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { ART, axe, contrast, createInvite, focusAudit, login, readSeed, save } from "./lib";

test.describe.configure({ mode: "serial" });
const seed = readSeed();
const LAYOUT = process.env.A11Y_LAYOUT_INVITE ?? "layout"; // "new" mints a fresh invite (needed to re-run after "layout" was consumed)
const SHOTS = path.join(ART, "shots");
fs.mkdirSync(SHOTS, { recursive: true });
const notes: Record<string, unknown> = {};

let candidate: BrowserContext; // keeps the layout invite's session cookie
let recruiter: BrowserContext;
let cPage: Page;
let rPage: Page;

test.beforeAll(async ({ browser }) => {
  candidate = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  cPage = await candidate.newPage();
  recruiter = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  rPage = await recruiter.newPage();
  await login(rPage);
  if (LAYOUT === "new") seed.invites.new = { name: "Candidate New", link: await createInvite(rPage, seed.jobId, "Candidate New", `new${Date.now()}@example.com`) };
  // join the layout invite in text mode
  await cPage.goto(seed.invites[LAYOUT]!.link);
  await cPage.getByRole("checkbox").check();
  await cPage.getByRole("button", { name: "Continue to device check" }).click();
  await cPage.getByRole("button", { name: "Join in text-only mode" }).click();
  await cPage.locator("#answer").waitFor();
  await cPage.getByText(/^Your turn/).first().waitFor();
});
test.afterAll(async () => {
  const file = path.join(ART, "note-layout.json");
  const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  save("note-layout.json", { ...prev, ...notes });
  await candidate.close();
  await recruiter.close();
});

const REFLOW = () => {
  const de = document.documentElement;
  const vw = de.clientWidth;
  const sel = (e: Element) => e.tagName.toLowerCase() + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\s+/).slice(0, 3).join(".") : "");
  const clippedByScroller = (e: Element) => {
    for (let a = e.parentElement; a; a = a.parentElement) {
      const o = getComputedStyle(a).overflowX;
      if (o !== "visible" && a.scrollWidth > a.clientWidth) return true;
    }
    return false;
  };
  const offenders = [...document.querySelectorAll("body *")]
    .filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.right > vw + 1 && getComputedStyle(e).position !== "fixed" && !clippedByScroller(e);
    })
    .slice(0, 6)
    .map((e) => ({ el: sel(e), right: Math.round(e.getBoundingClientRect().right) }));
  const innerScrollers = [...document.querySelectorAll("*")].filter((e) => ["auto", "scroll"].includes(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1).map((e) => sel(e).slice(0, 60));
  return { viewportWidth: vw, pageScrollWidth: de.scrollWidth, pageScrollsHorizontally: de.scrollWidth > vw + 1, offenders, innerHorizontalScrollers: innerScrollers };
};

test("reflow at 320 CSS px wide (= 400% zoom on a 1280px screen), recruiter pages", async () => {
  await rPage.setViewportSize({ width: 320, height: 256 });
  const pages: [string, string][] = [
    ["dashboard", "/dashboard"],
    ["job-published", `/dashboard/jobs/${seed.jobId}`],
    ["job-draft-editor", `/dashboard/jobs/${seed.draftJobId}`],
    ["compare", `/dashboard/jobs/${seed.jobId}/compare`],
    ["settings", "/dashboard/settings"],
    ["audit", "/dashboard/audit"],
  ];
  const out: Record<string, unknown> = {};
  for (const [name, url] of pages) {
    await rPage.goto(url);
    await rPage.waitForLoadState("networkidle");
    out[name] = await rPage.evaluate(REFLOW);
    if (["dashboard", "job-published", "compare"].includes(name)) await rPage.screenshot({ path: path.join(SHOTS, `reflow320-${name}.png`) });
  }
  // review page
  await rPage.goto(`/dashboard/jobs/${seed.jobId}`);
  const href = await rPage.getByRole("link", { name: "Review" }).first().getAttribute("href");
  await rPage.goto(href!);
  out.review = await rPage.evaluate(REFLOW);
  await rPage.screenshot({ path: path.join(SHOTS, "reflow320-review.png") });
  notes.reflow320Recruiter = out;
  await rPage.setViewportSize({ width: 1280, height: 800 });
});

test("reflow and zoom: candidate lobby and room at 320 and at 200% (640 wide)", async () => {
  const out: Record<string, unknown> = {};
  for (const [label, w, h] of [["320x256", 320, 256], ["200pct-640x400", 640, 400]] as const) {
    await cPage.setViewportSize({ width: w, height: h });
    await cPage.reload();
    await cPage.locator("#answer").waitFor();
    await cPage.getByText(/^Your turn/).first().waitFor();
    const room = await cPage.evaluate(() => {
      const r = (s: string) => document.querySelector(s)?.getBoundingClientRect();
      const cap = document.querySelector("p[aria-live]") as HTMLElement;
      const ta = r("#answer");
      const hdr = r("header");
      return {
        headerHeightPx: Math.round(hdr?.height ?? 0),
        viewportH: innerHeight,
        answerBoxTop: Math.round(ta?.top ?? 0),
        answerBoxVisibleWithoutScrolling: !!ta && ta.bottom <= innerHeight,
        captionScrollsInternally: cap.scrollHeight > cap.clientHeight + 1,
        captionIsKeyboardFocusable: cap.tabIndex >= 0,
        captionBox: [cap.clientHeight, cap.scrollHeight],
      };
    });
    (out as Record<string, unknown>)[label] = { room, reflow: await cPage.evaluate(REFLOW) };
    await cPage.screenshot({ path: path.join(SHOTS, `room-${label}.png`) });
    await cPage.screenshot({ path: path.join(SHOTS, `room-${label}-full.png`), fullPage: true });
  }
  notes.roomZoom = out;
  await cPage.setViewportSize({ width: 1280, height: 800 });

  // lobby at 320 (unconsumed invite, fresh context)
  const ctx = await candidate.browser()!.newContext({ viewport: { width: 320, height: 256 } });
  const p = await ctx.newPage();
  await p.goto(seed.invites.lobby!.link);
  const lobby: Record<string, unknown> = { notice: await p.evaluate(REFLOW) };
  await p.screenshot({ path: path.join(SHOTS, "lobby-notice-320.png"), fullPage: true });
  await p.getByRole("checkbox").check();
  await p.getByRole("button", { name: "Continue to device check" }).click();
  lobby.devices = await p.evaluate(REFLOW);
  await p.screenshot({ path: path.join(SHOTS, "lobby-devices-320.png"), fullPage: true });
  await ctx.close();
  notes.lobby320 = lobby;
});

test("text spacing (1.4.12) overrides in room and lobby", async () => {
  const CSS = "*{line-height:1.5 !important;letter-spacing:.12em !important;word-spacing:.16em !important} p{margin-bottom:2em !important}";
  const clipped = () =>
    [...document.querySelectorAll("body *")]
      .filter((e) => {
        const cs = getComputedStyle(e);
        return (cs.overflow === "hidden" || cs.textOverflow === "ellipsis") && (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1) && (e.textContent ?? "").trim().length > 0;
      })
      .map((e) => `${e.tagName.toLowerCase()}.${(e.className as string).split(" ").slice(0, 3).join(".")} "${(e.textContent ?? "").trim().slice(0, 30)}" ${e.scrollWidth}x${e.scrollHeight} in ${e.clientWidth}x${e.clientHeight}`);
  await cPage.reload();
  await cPage.locator("#answer").waitFor();
  const before = await cPage.evaluate(clipped);
  await cPage.addStyleTag({ content: CSS });
  const after = await cPage.evaluate(clipped);
  await cPage.screenshot({ path: path.join(SHOTS, "room-text-spacing.png") });
  notes.textSpacingRoom = { clippedBefore: before, clippedAfter: after };
  await cPage.reload();
});

test("reduced motion: avatar and spinner", async ({ browser }) => {
  const sample = async (reduce: boolean) => {
    const ctx = await browser.newContext({ reducedMotion: reduce ? "reduce" : "no-preference", viewport: { width: 1280, height: 800 } });
    // reuse the layout candidate's session cookie so the same interview resumes
    await ctx.addCookies(await candidate.cookies());
    const p = await ctx.newPage();
    await p.goto(seed.invites[LAYOUT]!.link);
    await p.locator("#answer").waitFor();
    await p.waitForTimeout(500);
    const seen = await p.evaluate(async () => {
      const get = (part: string) => document.querySelector(`[data-part="${part}"]`)?.getAttribute("transform") ?? "";
      const heads = new Set<string>();
      const bodies = new Set<string>();
      const eyes = new Set<string>();
      for (let i = 0; i < 45; i++) {
        heads.add(get("head"));
        bodies.add(get("body"));
        eyes.add(get("eyes"));
        await new Promise((r) => setTimeout(r, 100));
      }
      return { distinctHeadTransforms: heads.size, distinctBodyTransforms: bodies.size, distinctEyeTransforms: eyes.size, sampledSeconds: 4.5 };
    });
    await ctx.close();
    return seen;
  };
  notes.avatarMotion = { noPreference: await sample(false), reduce: await sample(true) };
});

test("keyboard focus obscured by the sticky save bar in the guide editor (2.4.11)", async () => {
  await rPage.setViewportSize({ width: 1280, height: 500 });
  await rPage.goto(`/dashboard/jobs/${seed.draftJobId}`);
  await rPage.getByRole("button", { name: "Publish guide" }).waitFor();
  const hits: object[] = [];
  let stops = 0;
  await rPage.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < 90; i++) {
    await rPage.keyboard.press("Tab");
    const r = await rPage.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const bar = document.querySelector(".sticky.bottom-3") as HTMLElement | null;
      if (!el || !bar || el === document.body) return null;
      if (bar.contains(el)) return { inBar: true };
      const a = el.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const overlap = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)) * Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
      return { name: (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 30), tag: el.tagName.toLowerCase(), fullyHidden: overlap >= a.width * a.height - 1, partlyHidden: overlap > 0, elTop: Math.round(a.top), barTop: Math.round(b.top) };
    });
    stops++;
    if (r && !("inBar" in r) && r.partlyHidden) hits.push(r);
  }
  notes.stickyBarObscuring = { viewport: "1280x500", tabStops: stops, stopsWhereFocusedElementIsPartlyOrFullyCoveredByBar: hits.length, examples: hits.slice(0, 6) };
  await rPage.screenshot({ path: path.join(SHOTS, "guide-editor-sticky-bar-1280x500.png") });
  await rPage.setViewportSize({ width: 1280, height: 800 });
});

test("custom accent colours: #ffd400 and #111111 (as built, then with the setting applied at :root)", async ({ browser }) => {
  // As built, the setting is saved but never reaches the UI: --color-accent is resolved at :root in globals.css,
  // above the wrapper that carries --accent. So each colour is measured twice: as built, and simulated by
  // overriding --color-accent / --color-on-accent at :root, which is what the setting is meant to do.
  const setAccent = async (hex: string) => {
    await rPage.goto("/dashboard/settings");
    await rPage.getByLabel("Accent colour", { exact: true }).fill(hex);
    await rPage.getByRole("button", { name: "Save settings" }).click();
    await rPage.waitForLoadState("networkidle");
    await rPage.waitForTimeout(600);
  };
  const ringList = (stops: object[]) => stops.filter((s) => (s as { ringContrast?: number }).ringContrast != null).map((s) => `${(s as { name: string }).name}: ${(s as { ringContrast: number }).ringContrast}:1`);
  const out: Record<string, unknown> = {};
  for (const hex of ["#ffd400", "#111111"]) {
    await setAccent(hex);
    const tag = hex.slice(1);
    const on = hex === "#ffd400" ? "#111318" : "#ffffff"; // what readableOn() returns
    const sim = `:root{--color-accent:${hex} !important;--color-on-accent:${on} !important}`;
    const res: Record<string, unknown> = { savedInSettings: true };

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const p = await ctx.newPage();
    await p.goto(seed.invites.lobby!.link);
    await p.getByRole("checkbox").check();
    const btnStyle = () => p.getByRole("button", { name: "Continue to device check" }).evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, fg: getComputedStyle(e).color }));
    res.asBuiltLobbyButton = await btnStyle();
    await p.screenshot({ path: path.join(SHOTS, `accent-${tag}-lobby-as-built.png`) });
    await p.addStyleTag({ content: sim });
    await p.waitForTimeout(400); // .btn transitions background-color for 120ms
    res.simulatedLobbyButton = await btnStyle();
    res.simulatedLobbyFocusRings = ringList(await focusAudit(p, `accent-${tag}-lobby-simulated`, 6));
    await contrast(p, `accent-${tag}-lobby-simulated`);
    await p.screenshot({ path: path.join(SHOTS, `accent-${tag}-lobby-simulated.png`) });
    await ctx.close();

    await cPage.reload();
    await cPage.locator("#answer").waitFor();
    await cPage.getByText(/^Your turn/).first().waitFor();
    res.asBuiltRoomFocusRings = ringList(await focusAudit(cPage, `accent-${tag}-room-as-built`, 4));
    await cPage.addStyleTag({ content: sim });
    res.simulatedRoomFocusRings = ringList(await focusAudit(cPage, `accent-${tag}-room-simulated`, 4));
    await contrast(cPage, `accent-${tag}-room-simulated`);
    res.simulatedRoomCurrentPartBar = await cPage.evaluate(() => getComputedStyle(document.querySelector("header ol li div")!).backgroundColor);
    await cPage.screenshot({ path: path.join(SHOTS, `accent-${tag}-room-simulated.png`) });
    out[hex] = res;
  }
  await setAccent("#2f5bea");
  notes.accent = out;
  expect(Object.keys(out)).toHaveLength(2);
});
