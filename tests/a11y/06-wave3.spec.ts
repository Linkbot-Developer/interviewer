import { expect, test, type Page } from "@playwright/test";
import { axe } from "./audit";
import { activeDescription, fresh, inviteLink, joinVoice, mergeSave, readLive, readSeed, recruiterContext, waitForTurn } from "./lib";

test.skip(!["a11y-wave3", "a11y-wave4", "a11y-wave5", "a11y-wave7"].includes(process.env.A11Y_OUT ?? ""), "wave-3/4 probes: run with A11Y_OUT=a11y-wave3|4|5");
test.describe.configure({ mode: "serial" });
const seed = readSeed();
const trail: Record<string, unknown> = {};
test.afterAll(() => mergeSave("note-wave3.json", trail));

const firstReviewHref = (page: Page) => page.locator('a[href*="/dashboard/candidates/"]').first().getAttribute("href");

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
  const { context, page } = await recruiterContext(browser);
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  await page.locator("summary").filter({ hasText: /^Adjustments for / }).first().click();
  const sel = page.getByLabel("Extra time");
  const ids = ((await sel.getAttribute("aria-describedby")) ?? "").split(/\s+/);
  const hintId = ids.find((x) => x.endsWith("-time-help"));
  expect(hintId, 'the time control is described by a "-time-help" element').toBeTruthy();
  const hint = (await page.locator(`[id="${hintId}"]`).textContent()) ?? "";
  expect(hint.trim().length, "the time hint has text").toBeGreaterThan(0);
  trail.allowance = {
    options: await sel.locator("option").allTextContents(),
    describedBy: ids.join(" "),
    hint,
  };
  await axe(page, "job-invite-form-allowance");
  await page.getByLabel("Candidate name").fill("Extra Time Candidate");
  await page.getByLabel("Email", { exact: true }).fill("extra@example.com");
  await sel.selectOption("150");
  await page.getByRole("button", { name: "Create link" }).click();
  await page.getByLabel(/^Interview link for /).first().waitFor();
  (trail.allowance as Record<string, unknown>).focusAfterCreate = await activeDescription(page);
  const link = await page.getByLabel(/^Interview link for /).first().inputValue();
  await context.close();

  const c = await fresh(browser);
  await c.page.clock.install({ time: Date.now() });
  await joinVoice(c.page, link);
  await waitForTurn(c.page);
  const headerText = ((await c.page.locator("header").first().textContent()) ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  const notice = c.page.getByText(/About 2 minutes/);
  const before = await notice.count();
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
  const link = await inviteLink(browser, seed.jobId, "Silence Candidate 150", "silence150@example.com", "150");
  const c = await fresh(browser);
  const posts: { atSec: number; body: string | null }[] = [];
  let t0 = 0;
  c.page.on("request", (r) => {
    if (r.url().includes("/api/interview/events") && r.method() === "POST") posts.push({ atSec: Math.round((Date.now() - t0) / 1000), body: r.postData() });
  });
  await joinVoice(c.page, link);
  await waitForTurn(c.page);
  t0 = Date.now();
  await c.page.waitForTimeout(55_000);
  const at55 = posts.filter((p) => p.body?.includes("long_silence")).length;
  await c.page.waitForTimeout(20_000);
  const at75 = posts.filter((p) => p.body?.includes("long_silence"));
  trail.longSilence150 = { flagsAt55s: at55, flagsAt75s: at75.length, firstFlag: at75[0] ?? null };
  await c.context.close();
});

test("reconnect: where focus returns, notice and inert state (F18)", async ({ browser }) => {
  const link = await inviteLink(browser, seed.jobId, "Reconnect Candidate W3", "reconnect3@example.com");
  const { context, page } = await fresh(browser);
  await joinVoice(page, link);
  await waitForTurn(page);
  await page.getByRole("button", { name: "Mute" }).focus();
  await context.setOffline(true);
  await page.getByText("Reconnecting…").waitFor({ timeout: 15_000 });
  const inertLandmarks = () => page.evaluate(() => [...document.querySelectorAll("header,main,footer")].map((e) => `${e.tagName}:${(e as HTMLElement).inert}`));
  const during = {
    inert: await inertLandmarks(),
    overlay: await page.evaluate(() => {
      const o = document.querySelector('[role="alert"]') as HTMLElement | null;
      if (!o) return null;
      const r = o.getBoundingClientRect();
      return { position: getComputedStyle(o).position, top: Math.round(r.top), bottom: Math.round(r.bottom), tabindex: o.getAttribute("tabindex") };
    }),
  };
  const tabbed: string[] = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    tabbed.push(await activeDescription(page));
  }
  await context.setOffline(false);
  await page.getByText("Reconnecting…").waitFor({ state: "detached", timeout: 30_000 });
  await page.waitForTimeout(1200);
  const liveLog = (await readLive(page)).slice(-8).map((e) => `${e.region} ${e.type}: ${e.text.slice(0, 90)}`);
  const reconnectedEls = await page.evaluate(() => [...document.querySelectorAll("*")].filter((e) => e.children.length === 0 && /Reconnected/.test(e.textContent ?? "")).map((e) => ({ tag: e.tagName, cls: e.className, role: e.getAttribute("role") ?? e.closest("[role]")?.getAttribute("role") ?? null, visible: (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === "fixed", text: e.textContent })));
  trail.reconnectW3 = {
    during,
    tabbedWhileOffline: tabbed,
    focusAfterReconnect: await activeDescription(page),
    liveLog,
    reconnectedEls,
    inertAfter: await inertLandmarks(),
  };
  await context.close();
});

test("short viewports: part line and progress hide at 420 px or less; room controls stay reachable (F25)", async ({ browser }) => {
  const link = await inviteLink(browser, seed.jobId, "Short Viewport W3", "short3@example.com");
  const { context, page } = await fresh(browser);
  await joinVoice(page, link);
  await waitForTurn(page);
  const rows: Record<string, unknown> = {};
  for (const [w, h] of [[320, 256], [320, 420], [360, 420], [640, 400], [640, 600]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    rows[`${w}x${h}`] = await page.evaluate(() => {
      const controls = document.querySelector("footer")!.getBoundingClientRect();
      const ol = document.querySelector("ol[aria-label^='Part']") as HTMLElement | null;
      return {
        progressVisible: !!ol && ol.getBoundingClientRect().height > 0 && getComputedStyle(ol).display !== "none",
        headerH: Math.round(document.querySelector("header")!.getBoundingClientRect().height),
        controlsTop: Math.round(controls.top),
        controlsBottom: Math.round(controls.bottom),
        viewportH: innerHeight,
        controlsFullyVisibleNoScroll: controls.top >= 0 && controls.bottom <= innerHeight,
        hScroll: document.documentElement.scrollWidth > innerWidth,
      };
    });
  }
  trail.shortViewports = rows;
  await context.close();
});

test("compare disclosure and review labels (F21)", async ({ browser }) => {
  const { context, page } = await recruiterContext(browser);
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
  await page.goto((await firstReviewHref(page))!);
  trail.review = {
    titleAttributes: await page.locator("[title]").count(),
    bandChipText: await page.locator(".chip").first().textContent(),
    scoreSrOnly: await page.locator(".sr-only", { hasText: "out of 5" }).first().textContent().catch(() => null),
    ariaLabelOnSpans: await page.locator("span[aria-label]").count(),
    extraTimeShown: await page.getByText(/Extra time/).count(),
  };
  await context.close();
});

test("typing with a real keyboard is not interrupted by the guide editor's error box", async ({ browser }) => {
  const { context, page } = await recruiterContext(browser);
  await page.goto(`/dashboard/jobs/${seed.draftJobId}`);
  await page.getByRole("button", { name: /Publish guide/ }).click();
  await page.getByRole("alert").filter({ hasText: "Fix these before publishing" }).waitFor();
  const title = page.locator("#r0-title");
  await title.click();
  await page.keyboard.type("ABCDEF", { delay: 60 });
  trail.typingGuideEditorWithErrorBox = { typed: "ABCDEF", fieldValueEndsWith: (await title.inputValue()).slice(-8), focusAfter: await activeDescription(page) };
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

  const { context, page } = await recruiterContext(browser);
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  await typeInto(page, "invite form", page.getByLabel("Candidate name"), "Candidate name", "Typed Name Here");
  await typeInto(page, "invite form", page.getByLabel("Email", { exact: true }), "Email", "typed@example.com");
  await page.goto("/dashboard/jobs/new");
  const fields = page.locator("input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea");
  const count = await fields.count();
  for (let i = 0; i < Math.min(count, 4); i++) {
    const f = fields.nth(i);
    if ((await f.getAttribute("type")) === "number") continue;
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
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  await page.goto((await firstReviewHref(page))!);
  await typeInto(page, "review", page.locator("textarea").first(), "Note", "Typed recruiter note text");
  trail.typingEveryField = results;
  await context.close();
});
