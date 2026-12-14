import { expect, test, type Browser, type Page } from "@playwright/test";
import fs from "node:fs";
import { activeDescription, ART, axe, createInvite, LIVE_LOG_SCRIPT, login, readSeed, save } from "./lib";

// Wave 3 probes for the behaviours that changed after wave 2. Only meaningful against the wave-3 build.
test.skip(!["a11y-wave3", "a11y-wave4", "a11y-wave5", "a11y-wave7"].includes(process.env.A11Y_OUT ?? ""), "wave-3/4 probes: run with A11Y_OUT=a11y-wave3|4|5");
test.describe.configure({ mode: "serial" });
const seed = readSeed();
const trail: Record<string, unknown> = {};
test.afterAll(() => {
  // Merge with any earlier partial run so -g reruns do not erase other results. Same file name in every wave folder.
  const file = `${ART}/note-wave3.json`;
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  save("note-wave3.json", { ...old, ...trail });
});

async function fresh(browser: Browser, viewport = { width: 1280, height: 800 }) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript({ content: LIVE_LOG_SCRIPT });
  return { context, page: await context.newPage() };
}

async function login0(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await login(page);
  return { context, page };
}

async function join(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.getByRole("button", { name: "Join in text-only mode" }).click();
  await page.locator("#answer").waitFor();
}

test("login: failed sign-in leaves focus and association in place (F24)", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  await page.goto("/login");
  await page.getByLabel("Email").fill("qa@example.com");
  await page.getByLabel("Password").fill("definitely-wrong-password");
  await page.getByLabel("Password").press("Enter");
  await page.locator("#login-error").waitFor();
  await page.waitForTimeout(600);
  const btn = page.getByRole("button", { name: /Sign in|Signing in/ });
  trail.login = {
    focus: await activeDescription(page),
    buttonText: await btn.textContent(),
    buttonAriaDisabled: await btn.getAttribute("aria-disabled"),
    buttonDescribedBy: await btn.getAttribute("aria-describedby"),
    alertText: await page.locator("#login-error").textContent(),
  };
  await context.close();
});

test("invite form: time allowance select, then an interview at 150% (F11)", async ({ browser }) => {
  const { context, page } = await login0(browser);
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  // Extra time and typed answers sit in the person's "Adjustments" disclosure (closed by default): open it first.
  await page.locator("summary").filter({ hasText: /^Adjustments for / }).first().click();
  const sel = page.getByLabel("Extra time");
  // The hints are now `<row>-time-help` / `<row>-text-help`, wired by aria-describedby. Assert that wiring, not a fixed id.
  const hintOf = async (control: ReturnType<Page["locator"]>, kind: "time" | "text") => {
    const ids = ((await control.getAttribute("aria-describedby")) ?? "").split(/\s+/);
    const id = ids.find((x) => x.endsWith(`-${kind}-help`));
    expect(id, `the ${kind} control is described by a "-${kind}-help" element`).toBeTruthy();
    const text = (await page.locator(`[id="${id}"]`).textContent()) ?? "";
    expect(text.trim().length, `the ${kind} hint has text`).toBeGreaterThan(0);
    return { describedBy: ids.join(" "), hint: text };
  };
  trail.allowance = {
    options: await sel.locator("option").allTextContents(),
    ...(await hintOf(sel, "time")),
  };
  await axe(page, "job-invite-form-allowance");
  await page.getByLabel("Candidate name").fill("Extra Time Candidate");
  await page.getByLabel("Email", { exact: true }).fill("extra@example.com");
  await sel.selectOption("150");
  const allow = page.getByRole("checkbox", { name: "Allow typed answers" }); // by role: row buttons also say "Allow typed answers"; wave 5 builds only
  if (await allow.count()) {
    trail.allowTextCheckbox = { checkedByDefault: await allow.isChecked(), ...(await hintOf(allow, "text")) };
    await allow.check();
  }
  await page.getByRole("button", { name: "Create link" }).click();
  await page.getByLabel(/^Interview link for /).first().waitFor();
  (trail.allowance as Record<string, unknown>).focusAfterCreate = await activeDescription(page);
  const link = await page.getByLabel(/^Interview link for /).first().inputValue();
  await context.close();

  // Candidate side, with a controllable clock so the near-end notice can be reached.
  const c = await fresh(browser);
  await c.page.clock.install({ time: Date.now() });
  await join(c.page, link);
  await c.page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });
  const headerText = ((await c.page.locator("header").first().textContent()) ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  const notice = c.page.getByText(/About 2 minutes/);
  const before = await notice.count();
  // Standard length (30 min) would warn at 28:00. At 150% the planned time is 45:00.
  await c.page.clock.fastForward("30:00");
  await c.page.waitForTimeout(1500);
  const at30 = await notice.count();
  await c.page.clock.fastForward("13:30");
  await c.page.waitForTimeout(1500);
  const n = await notice.count();
  trail.extraTimeRoom = {
    headerText,
    noticeBeforeAnyWait: before,
    noticeAt30min: at30,
    noticeAt43_5min: n,
    noticeMarkup: n ? await notice.first().evaluate((e) => ({ tag: e.tagName, role: e.getAttribute("role"), live: e.closest("[aria-live]")?.getAttribute("aria-live") ?? null, nearestRole: e.closest("[role]")?.getAttribute("role") ?? null, text: e.textContent })) : null,
  };
  if (n) await axe(c.page, "room-time-notice");
  await c.context.close();
});

test("long-silence threshold stretches with the allowance (F11, real time)", async ({ browser }) => {
  test.setTimeout(180_000);
  const { context, page } = await login0(browser);
  const link = await createInvite(page, seed.jobId, "Silence Candidate 150", "silence150@example.com", "150");
  await context.close();
  const c = await fresh(browser);
  const posts: { atSec: number; body: string | null }[] = [];
  let t0 = 0;
  c.page.on("request", (r) => {
    if (r.url().includes("/api/interview/events") && r.method() === "POST") posts.push({ atSec: Math.round((Date.now() - t0) / 1000), body: r.postData() });
  });
  await join(c.page, link);
  await c.page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });
  t0 = Date.now();
  await c.page.waitForTimeout(55_000); // standard threshold is 45 s; at 150% it should be 67.5 s
  const at55 = posts.filter((p) => p.body?.includes("long_silence")).length;
  await c.page.waitForTimeout(20_000);
  const at75 = posts.filter((p) => p.body?.includes("long_silence"));
  trail.longSilence150 = { flagsAt55s: at55, flagsAt75s: at75.length, firstFlag: at75[0] ?? null };
  await c.context.close();
});

test("reconnect: focus returns to the answer box, notice and inert state (F18)", async ({ browser }) => {
  const { context: rc, page: rp } = await login0(browser);
  const link = await createInvite(rp, seed.jobId, "Reconnect Candidate W3", "reconnect3@example.com");
  await rc.close();
  const { context, page } = await fresh(browser);
  await join(page, link);
  await page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });
  await page.locator("#answer").fill("half typed answer");
  await page.locator("#answer").focus();
  await context.setOffline(true);
  await page.getByText("Reconnecting…").waitFor({ timeout: 15_000 });
  const during = await page.evaluate(() => {
    const o = document.querySelector('[role="alert"]') as HTMLElement | null;
    const r = o?.getBoundingClientRect();
    return {
      inert: [...document.querySelectorAll("header,main,footer")].map((e) => `${e.tagName}:${(e as HTMLElement).inert}`),
      overlay: o ? { position: getComputedStyle(o).position, top: Math.round(r!.top), bottom: Math.round(r!.bottom), tabindex: o.getAttribute("tabindex") } : null,
    };
  });
  const tabbed: string[] = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    tabbed.push(await activeDescription(page));
  }
  await context.setOffline(false);
  await page.getByText("Reconnecting…").waitFor({ state: "detached", timeout: 30_000 });
  await page.waitForTimeout(1200);
  const liveLog = await page.evaluate(() => (window as unknown as { __live: { region: string; text: string; type: string }[] }).__live.slice(-8).map((e) => `${e.region} ${e.type}: ${e.text.slice(0, 90)}`));
  const reconnectedEls = await page.evaluate(() => [...document.querySelectorAll("*")].filter((e) => e.children.length === 0 && /Reconnected/.test(e.textContent ?? "")).map((e) => ({ tag: e.tagName, cls: e.className, role: e.getAttribute("role") ?? e.closest("[role]")?.getAttribute("role") ?? null, visible: (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === "fixed", text: e.textContent })));
  trail.reconnectW3 = {
    during,
    tabbedWhileOffline: tabbed,
    focusAfterReconnect: await activeDescription(page),
    draftKept: await page.locator("#answer").inputValue(),
    liveLog,
    reconnectedEls,
    inertAfter: await page.evaluate(() => [...document.querySelectorAll("header,main,footer")].map((e) => `${e.tagName}:${(e as HTMLElement).inert}`)),
  };
  await context.close();
});

test("short viewports: part line and progress hide at 420 px or less; answer box stays reachable (F25)", async ({ browser }) => {
  const { context: rc, page: rp } = await login0(browser);
  const link = await createInvite(rp, seed.jobId, "Short Viewport W3", "short3@example.com");
  await rc.close();
  const { context, page } = await fresh(browser);
  await join(page, link);
  await page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });
  const rows: Record<string, unknown> = {};
  for (const [w, h] of [[320, 256], [320, 420], [360, 420], [640, 400], [640, 600]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    rows[`${w}x${h}`] = await page.evaluate(() => {
      const ta = document.querySelector("#answer")!.getBoundingClientRect();
      const ol = document.querySelector("ol[aria-label^='Part']") as HTMLElement | null;
      return {
        progressVisible: !!ol && ol.getBoundingClientRect().height > 0 && getComputedStyle(ol).display !== "none",
        headerH: Math.round(document.querySelector("header")!.getBoundingClientRect().height),
        answerTop: Math.round(ta.top),
        answerBottom: Math.round(ta.bottom),
        viewportH: innerHeight,
        answerFullyVisibleNoScroll: ta.top >= 0 && ta.bottom <= innerHeight,
        hScroll: document.documentElement.scrollWidth > innerWidth,
      };
    });
  }
  trail.shortViewports = rows;
  await context.close();
});

test("compare disclosure and review labels (F21)", async ({ browser }) => {
  const { context, page } = await login0(browser);
  await page.goto(`/dashboard/jobs/${seed.jobId}/compare`);
  const summary = page.locator("summary", { hasText: "What the columns and labels mean" });
  await summary.focus();
  const before = await summary.evaluate((e) => (e.parentElement as HTMLDetailsElement).open);
  await page.keyboard.press("Enter");
  const after = await summary.evaluate((e) => (e.parentElement as HTMLDetailsElement).open);
  trail.compare = {
    detailsOpenBefore: before,
    detailsOpenAfterEnter: after,
    titleAttributesOnPage: await page.locator("[title]").count(),
    disclosureText: ((await summary.evaluate((e) => e.parentElement!.textContent)) ?? "").replace(/\s+/g, " ").slice(0, 260),
  };
  await axe(page, "compare-disclosure-open");
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  const href = await page.locator('a[href*="/dashboard/candidates/"]').first().getAttribute("href");
  await page.goto(href!);
  trail.review = {
    titleAttributes: await page.locator("[title]").count(),
    bandChipText: await page.locator(".chip").first().textContent(),
    scoreSrOnly: await page.locator(".sr-only", { hasText: "out of 5" }).first().textContent().catch(() => null),
    ariaLabelOnSpans: await page.locator("span[aria-label]").count(),
    extraTimeShown: await page.getByText(/Extra time/).count(),
  };
  await context.close();
});

test("typing with a real keyboard is not interrupted by the focusing refs (room h1, guide-editor error box)", async ({ browser }) => {
  const { context: rc, page: rp } = await login0(browser);
  const link = await createInvite(rp, seed.jobId, "Typing Candidate W3", "typing3@example.com");
  // Guide editor with the error box showing: type into a field and see where focus goes.
  await rp.goto(`/dashboard/jobs/${seed.draftJobId}`);
  await rp.getByRole("button", { name: /Publish guide/ }).click();
  await rp.getByRole("alert").filter({ hasText: "Fix these before publishing" }).waitFor();
  const title = rp.locator("#r0-title");
  await title.click();
  await rp.keyboard.type("ABCDEF", { delay: 60 });
  trail.typingGuideEditorWithErrorBox = { typed: "ABCDEF", fieldValueEndsWith: (await title.inputValue()).slice(-8), focusAfter: await activeDescription(rp) };
  await rc.close();

  const { context, page } = await fresh(browser);
  await join(page, link);
  await page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });
  const answer = page.locator("#answer");
  await answer.click();
  await page.keyboard.type("Hello there friend", { delay: 60 });
  trail.typingInRoom = { typed: "Hello there friend", valueInBox: await answer.inputValue(), focusAfter: await activeDescription(page) };
  await context.close();
});

test("room typing, key by key: where do focus and the value go after each key", async ({ browser }) => {
  const { context: rc, page: rp } = await login0(browser);
  const link = await createInvite(rp, seed.jobId, "Typing Candidate W3b", "typing3b@example.com");
  await rc.close();
  const { context, page } = await fresh(browser);
  await join(page, link);
  await page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2000);
  await page.locator("#answer").click();
  const steps: { key: string; value: string; focus: string }[] = [];
  for (const key of "Hello") {
    await page.keyboard.press(key);
    await page.waitForTimeout(150);
    steps.push({ key, value: await page.locator("#answer").inputValue(), focus: await activeDescription(page) });
  }
  // Does clicking the box again help, and does a Tab from the h1 reach the box?
  await page.locator("#answer").click();
  await page.keyboard.press("x");
  await page.waitForTimeout(150);
  steps.push({ key: "x (after re-click)", value: await page.locator("#answer").inputValue(), focus: await activeDescription(page) });
  trail.typingRoomKeyByKey = steps;
  await context.close();
});

test("real-keyboard interview: type each answer key by key and send with Enter, three turns", async ({ browser }) => {
  test.setTimeout(180_000);
  const { context: rc, page: rp } = await login0(browser);
  const link = await createInvite(rp, seed.jobId, "Keyboard Interview W4", "kbd4@example.com");
  await rc.close();
  const { context, page } = await fresh(browser);
  await page.goto(link);
  await page.getByRole("checkbox").focus();
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "Continue to device check" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: /Check your camera/ }).waitFor();
  const lobbyFocus = await activeDescription(page);
  await page.getByRole("button", { name: "Join in text-only mode" }).focus();
  await page.keyboard.press("Enter");
  await page.locator("#answer").waitFor();
  const turns: Record<string, unknown>[] = [];
  const text = "I led the migration in stages and measured the results.";
  for (let i = 0; i < 3; i++) {
    await page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });
    await page.locator("#answer").click();
    await page.keyboard.type(text, { delay: 8 });
    const typed = await page.locator("#answer").inputValue();
    const focusWhileTyping = await activeDescription(page);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (document.querySelector("#answer") as HTMLTextAreaElement | null)?.value === "", null, { timeout: 15_000 });
    turns.push({ turn: i + 1, typedAll: typed === text, typedLength: typed.length, focusWhileTyping, sentAndCleared: true });
  }
  trail.keyboardInterview = { lobbyFocus, turns };
  await context.close();
});

test("typing key by key in every text field: login, invite form, new job, settings, review note, guide editor", async ({ browser }) => {
  const results: { where: string; field: string; typedAll: boolean; focusStayed: boolean; value: string }[] = [];
  async function typeInto(page: Page, where: string, locator: ReturnType<Page["locator"]>, field: string, text: string) {
    await locator.click();
    await locator.selectText().catch(() => {});
    await page.keyboard.press("Backspace");
    await page.keyboard.type(text, { delay: 25 });
    const value = await locator.inputValue();
    const focusStayed = await locator.evaluate((e) => e === document.activeElement);
    results.push({ where, field, typedAll: value === text, focusStayed, value: value.slice(0, 40) });
  }
  const { context: lc, page: lp } = await fresh(browser);
  await lp.goto("/login");
  await typeInto(lp, "login", lp.getByLabel("Email"), "Email", "someone@example.com");
  await typeInto(lp, "login", lp.getByLabel("Password"), "Password", "abcdefghij");
  await lc.close();

  const { context, page } = await login0(browser);
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  await typeInto(page, "invite form", page.getByLabel("Candidate name"), "Candidate name", "Typed Name Here");
  await typeInto(page, "invite form", page.getByLabel("Email", { exact: true }), "Email", "typed@example.com");
  await page.goto("/dashboard/jobs/new");
  const fields = page.locator("input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea");
  const count = await fields.count();
  for (let i = 0; i < Math.min(count, 4); i++) {
    const f = fields.nth(i);
    const type = await f.getAttribute("type");
    if (type === "number") continue;
    await typeInto(page, "new job", f, (await f.getAttribute("name")) ?? `field ${i}`, "Typed text for this field");
  }
  await page.goto("/dashboard/settings");
  await typeInto(page, "settings", page.getByLabel("Agency name"), "Agency name", "Typed Agency Name");
  await typeInto(page, "settings", page.getByLabel("Contact for candidate data requests"), "Contact", "privacy@example.com");
  await page.goto(`/dashboard/jobs/${seed.draftJobId}`);
  await typeInto(page, "guide editor", page.locator("#r0-title"), "Round 1 title", "Typed round title");
  await typeInto(page, "guide editor", page.locator("#r0-goal"), "Round 1 goal", "Typed goal text for the round");
  await typeInto(page, "guide editor", page.getByLabel("Question 1, round 1", { exact: true }), "Question 1", "Typed question one?");
  await page.getByRole("button", { name: /Publish guide/ }).click();
  await page.getByRole("alert").filter({ hasText: "Fix these before publishing" }).waitFor();
  await typeInto(page, "guide editor (errors showing)", page.locator("#r0-title"), "Round 1 title", "Typed with errors up");
  await typeInto(page, "guide editor (errors showing)", page.getByLabel("Question 2, round 1", { exact: true }), "Question 2", "Typed second question?");
  const href = await (async () => { await page.goto(`/dashboard/jobs/${seed.jobId}`); return page.locator('a[href*="/dashboard/candidates/"]').first().getAttribute("href"); })();
  await page.goto(href!);
  const note = page.locator("textarea").first();
  await typeInto(page, "review", note, "Note", "Typed recruiter note text");
  trail.typingEveryField = results;
  await context.close();
});
