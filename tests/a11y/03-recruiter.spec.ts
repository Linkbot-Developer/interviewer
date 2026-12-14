import { expect, test } from "@playwright/test";
import { activeDescription, ariaSnap, axe, contrast, focusAudit, LIVE_LOG_SCRIPT, login, openDisclosure, openRound, readSeed, save, targets } from "./lib";

test.describe.configure({ mode: "serial" });
const seed = readSeed();
const titles: Record<string, string> = {};

test("dashboard, job page, compare, settings, audit with data", async ({ page, context }) => {
  await context.addInitScript({ content: LIVE_LOG_SCRIPT });
  await login(page);
  const visit = async (name: string, url: string, tabs = 30) => {
    await page.goto(url);
    await page.waitForLoadState("networkidle");
    titles[name] = await page.title();
    await axe(page, name);
    await ariaSnap(page, name);
    await contrast(page, name);
    await targets(page, name);
    await focusAudit(page, name, tabs);
  };
  await visit("dashboard", "/dashboard");
  await visit("job-published", `/dashboard/jobs/${seed.jobId}`, 40);
  await visit("compare", `/dashboard/jobs/${seed.jobId}/compare`);
  await visit("settings", "/dashboard/settings");
  await visit("audit", "/dashboard/audit");
  // nav: is the current page marked?
  await page.goto("/dashboard/settings");
  save("note-nav-current.json", await page.evaluate(() => [...document.querySelectorAll("header nav a")].map((a) => ({ text: a.textContent, ariaCurrent: a.getAttribute("aria-current") }))));
  save("note-titles.json", titles);
});

test("review page: scorecard, decision, note, delete confirmation", async ({ page, context }) => {
  await context.addInitScript({ content: LIVE_LOG_SCRIPT });
  await login(page);
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  const reviewLinks = page.getByRole("link", { name: "Review" });
  await reviewLinks.first().waitFor();
  const hrefs = await reviewLinks.evaluateAll((a) => a.map((x) => (x as HTMLAnchorElement).href));
  save("note-review-hrefs.json", hrefs);
  await page.goto(hrefs[0]!);
  const notes: Record<string, unknown> = {};
  if (await page.getByRole("button", { name: "Generate scorecard" }).count()) {
    await page.getByRole("button", { name: "Generate scorecard" }).click();
    await page.waitForLoadState("networkidle");
  }
  notes.title = await page.title();
  notes.scorecardPresent = (await page.getByRole("heading", { name: "Scorecard" }).count()) > 0;
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await axe(page, "review-completed");
  await ariaSnap(page, "review-completed");
  await contrast(page, "review-completed");
  await targets(page, "review-completed");
  await focusAudit(page, "review-completed", 70);

  notes.scorePips = await page.evaluate(() => [...document.querySelectorAll("[aria-label$='out of 5']")].slice(0, 2).map((e) => ({ tag: e.tagName, role: e.getAttribute("role"), label: e.getAttribute("aria-label"), visibleText: e.textContent })));
  notes.bandChipTitleOnly = await page.evaluate(() => [...document.querySelectorAll("[title]")].map((e) => `${e.tagName}:${e.getAttribute("title")?.slice(0, 40)}`).slice(0, 5));
  notes.quoteLinks = await page.evaluate(() => [...document.querySelectorAll("blockquote a")].length);

  // Decision button: what happens to focus, and is the result announced?
  await page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));
  const hold = page.getByRole("button", { name: "Hold", exact: true });
  await hold.focus();
  await page.keyboard.press("Enter");
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(800);
  notes.focusAfterDecision = await activeDescription(page);
  notes.liveAfterDecision = await page.evaluate(() => (window as unknown as { __live: { region: string; text: string }[] }).__live.map((e) => `${e.region}: ${e.text}`));
  notes.holdPressedNow = await page.getByRole("button", { name: "Hold", exact: true }).getAttribute("aria-pressed");

  // Save note.
  await openDisclosure(page, "Notes"); // closed disclosure since Wave 5
  await page.getByLabel("Note").fill("Strong on delivery; follow up on team size.");
  await page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));
  await page.getByRole("button", { name: "Save note" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(800);
  notes.focusAfterSaveNote = await activeDescription(page);
  notes.liveAfterSaveNote = await page.evaluate(() => (window as unknown as { __live: { text: string }[] }).__live.map((e) => e.text));

  // Delete confirmation: focus handling. Cancelled, nothing is deleted.
  await openDisclosure(page, "Data and deletion"); // closed disclosure since Wave 5
  await page.getByRole("button", { name: "Delete candidate data" }).focus();
  await page.keyboard.press("Enter");
  notes.focusAfterArm = await activeDescription(page);
  notes.confirmButtonsAnnounced = await page.evaluate(() => (window as unknown as { __live: { text: string }[] }).__live.slice(-2).map((e) => e.text));
  await axe(page, "review-delete-armed");
  await page.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("Enter");
  notes.focusAfterCancel = await activeDescription(page);

  // Transcript search live count.
  await page.getByLabel("Search the transcript").fill("team");
  notes.searchStatus = await page.locator("[role=status]").filter({ hasText: /turns/ }).first().textContent();
  save("note-review-keyboard.json", notes);

  // Second candidate (ended early) and the not-yet-scored states.
  if (hrefs[1]) {
    await page.goto(hrefs[1]);
    await axe(page, "review-ended-early");
    await ariaSnap(page, "review-ended-early");
  }
});

test("guide editor: reorder focus, validation errors, label association", async ({ page, context }) => {
  await context.addInitScript({ content: LIVE_LOG_SCRIPT });
  await login(page);
  await page.goto(`/dashboard/jobs/${seed.draftJobId}`);
  const notes: Record<string, unknown> = {};
  await expect(page.getByRole("button", { name: "Publish guide" })).toBeVisible();
  notes.accessibleNamesOfFirstRound = await page.evaluate(() => {
    // Rounds are list items li#round-N now (no section.card); the controls exist in the DOM while the disclosure is closed.
    const sec = document.querySelector("li[id^='round-']")!;
    return [...sec.querySelectorAll("input,select,textarea,button")].slice(0, 14).map((e) => {
      const el = e as HTMLInputElement;
      return { tag: e.tagName.toLowerCase(), label: e.getAttribute("aria-label"), htmlLabelFor: el.labels?.length ? el.labels[0]!.textContent : null, text: e.tagName === "BUTTON" ? e.textContent : undefined };
    });
  });
  notes.duplicateAccessibleNames = await page.evaluate(() => {
    const counts: Record<string, number> = {};
    document.querySelectorAll("[aria-label]").forEach((e) => {
      const l = e.getAttribute("aria-label")!;
      counts[l] = (counts[l] ?? 0) + 1;
    });
    return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 1).slice(0, 12));
  });
  notes.unlabelledFields = await page.evaluate(() => [...document.querySelectorAll("input,textarea,select")].filter((e) => !(e as HTMLInputElement).labels?.length && !e.getAttribute("aria-label") && !e.getAttribute("aria-labelledby")).length);
  notes.labelsNotAssociated = await page.evaluate(() => [...document.querySelectorAll("label")].filter((l) => !(l as HTMLLabelElement).control).length);
  notes.removeButtonsWithoutContext = await page.getByRole("button", { name: "Remove", exact: true }).count();

  // Reorder: focus the first "Move round down" and press Enter.
  await page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));
  await openRound(page, 1); // w5: Move up/down are inside the open round (one open at a time)
  const down = page.getByRole("button", { name: /^Move round \d+ down$|^Move round down$/ }).first();
  await down.focus();
  const before = await page.locator("li[id^='round-'] input[maxlength='80']").first().inputValue(); // section.card is gone; see above
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  notes.firstRoundTitleBefore = before;
  notes.firstRoundTitleAfter = await page.locator("li[id^='round-'] input[maxlength='80']").first().inputValue(); // section.card is gone; see above
  notes.focusAfterMoveDown = await activeDescription(page);
  notes.liveAfterMove = await page.evaluate(() => (window as unknown as { __live: unknown[] }).__live);

  // Minutes field: clear it.
  const minutes = page.locator("input[type=number]").first();
  await minutes.fill("");
  notes.minutesAfterClear = await minutes.inputValue();

  // Validation error state: push total minutes over the length.
  await minutes.fill("45");
  await page.getByRole("button", { name: "Save draft" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1200);
  notes.focusAfterSaveDraft = await activeDescription(page);
  notes.savedMessageRole = await page.locator("span[role=status]").count();
  await page.getByRole("button", { name: "Publish guide" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  notes.alertAfterPublishAttempt = await page.getByText("Fix these before publishing").count();
  notes.focusAfterPublishAttempt = await activeDescription(page);
  notes.errorsSitBelowStickyBar = await page.evaluate(() => {
    const a = document.querySelector("[role=alert]:not(next-route-announcer)") as HTMLElement | null;
    const bar = document.querySelector(".sticky.bottom-3") as HTMLElement | null;
    return a && bar ? { alertTop: Math.round(a.getBoundingClientRect().top), viewportH: innerHeight, barTop: Math.round(bar.getBoundingClientRect().top) } : null;
  });
  await axe(page, "job-draft-guide-editor-issues");
  save("note-guide-editor.json", notes);
});
