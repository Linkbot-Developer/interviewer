import { expect, test, type Browser, type Page } from "@playwright/test";
import { activeDescription, ariaSnap, axe, contrast, finishInterview, focusAudit, LIVE_LOG_SCRIPT, readSeed, save, targets, ANSWER } from "./lib";

test.describe.configure({ mode: "serial" });
const seed = readSeed();

async function fresh(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript({ content: LIVE_LOG_SCRIPT });
  return { context, page: await context.newPage() };
}

/** Consent, continue and join in text mode using the keyboard only; records where focus lands after each step. */
async function joinTextByKeyboard(page: Page, link: string, trail: Record<string, unknown>) {
  await page.goto(link);
  await page.getByRole("checkbox").focus();
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "Continue to device check" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: /Check your camera/ }).waitFor();
  trail.focusAfterContinue = await activeDescription(page);
  trail.titleAfterContinue = await page.title();
  await page.getByRole("button", { name: "Join in text-only mode" }).focus();
  await page.keyboard.press("Enter");
  await page.locator("#answer").waitFor();
  trail.focusAfterJoin = await activeDescription(page);
  trail.titleInRoom = await page.title();
}

const listening = (page: Page) => page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });

test("link-invalid and link-expired screens", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  await page.goto("/i/" + "x".repeat(32));
  await expect(page.getByRole("heading", { name: "This link is not valid" })).toBeVisible();
  await axe(page, "link-invalid");
  await ariaSnap(page, "link-invalid");
  save("note-link-invalid.json", { title: await page.title(), h1Count: await page.locator("h1").count(), focus: await activeDescription(page) });

  await page.goto(seed.invites.expired!.link);
  await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
  await axe(page, "link-expired");
  await contrast(page, "link-expired");
  await context.close();
});

test("lobby: notice step and device step, keyboard only", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  const trail: Record<string, unknown> = {};
  await page.goto(seed.invites.lobby!.link);
  await expect(page.getByRole("heading", { name: "Your interviewer is an AI" })).toBeVisible();
  trail.titleNotice = await page.title();
  await axe(page, "lobby-notice");
  await ariaSnap(page, "lobby-notice");
  await contrast(page, "lobby-notice");
  await targets(page, "lobby-notice");
  await focusAudit(page, "lobby-notice", 20);

  // Is the step indicator's current step exposed to assistive tech?
  trail.stepIndicator = await page.evaluate(() => [...document.querySelectorAll('ol[aria-label="Steps"] li')].map((li) => ({ text: li.textContent, ariaCurrent: li.getAttribute("aria-current"), classes: li.className })));
  // Disabled Continue button: is the reason programmatically available?
  const cont = page.getByRole("button", { name: "Continue to device check" });
  trail.continueDisabledBeforeConsent = await cont.isDisabled();
  trail.continueDescribedBy = await cont.getAttribute("aria-describedby");

  await page.getByRole("checkbox").focus();
  await page.keyboard.press("Space");
  await cont.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: /Check your camera/ })).toBeVisible();
  trail.focusAfterContinue = await activeDescription(page);
  trail.titleDevices = await page.title();
  await axe(page, "lobby-devices-initial");
  await ariaSnap(page, "lobby-devices-initial");
  await contrast(page, "lobby-devices-initial");
  await targets(page, "lobby-devices-initial");
  await focusAudit(page, "lobby-devices-initial", 20);

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole("button", { name: "Turn on camera and microphone" }).focus();
  await page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));
  await page.keyboard.press("Enter");
  await expect(page.getByText(/We cannot use your microphone/)).toBeVisible();
  trail.focusAfterEnableDevicesBlocked = await activeDescription(page);
  trail.liveEventsAfterEnableDevicesBlocked = await page.evaluate(() => (window as unknown as { __live: unknown[] }).__live);
  await axe(page, "lobby-devices-blocked");
  await ariaSnap(page, "lobby-devices-blocked");
  await contrast(page, "lobby-devices-blocked");

  // Back button returns to step 1: where does focus go?
  await page.getByRole("button", { name: "Back" }).focus();
  await page.keyboard.press("Enter");
  trail.focusAfterBack = await activeDescription(page);
  save("note-lobby-keyboard.json", trail);
  await context.close();
});

test("room in text mode: states, focus, live regions, End confirmation, closing", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  const trail: Record<string, unknown> = {};
  await joinTextByKeyboard(page, seed.invites.main!.link, trail);
  await listening(page);
  trail.titleListening = await page.title();
  trail.headings = await page.evaluate(() => [...document.querySelectorAll("h1,h2,h3")].map((h) => h.tagName + " " + h.textContent));
  trail.focusWhenListening = await activeDescription(page);
  trail.landmarks = await page.evaluate(() =>
    ["header", "main", "footer", "form", "section[aria-label]", "aside"].map((s) => ({ s, n: document.querySelectorAll(s).length })),
  );
  trail.answerBoxOutsideMain = await page.evaluate(() => !document.querySelector("main")?.contains(document.querySelector("#answer")));
  trail.answerBoxDescribedBy = await page.locator("#answer").getAttribute("aria-describedby");
  trail.timerMarkup = await page.evaluate(() => document.querySelector('[aria-label="Elapsed time"]')?.outerHTML.slice(0, 200));
  trail.progressMarkup = await page.evaluate(() => document.querySelector("header ol")?.outerHTML.slice(0, 600));
  trail.toggleButtons = await page.evaluate(() => [...document.querySelectorAll("footer button")].map((b) => ({ label: b.textContent, pressed: b.getAttribute("aria-pressed") })));
  trail.captionScrollable = await page.evaluate(() => {
    const p = document.querySelector("p[aria-live]") as HTMLElement;
    return { scrollHeight: p.scrollHeight, clientHeight: p.clientHeight, tabbable: p.tabIndex >= 0, overflowY: getComputedStyle(p).overflowY };
  });

  await axe(page, "room-text-listening");
  await ariaSnap(page, "room-text-listening");
  await contrast(page, "room-text-listening");
  await targets(page, "room-text-listening");
  await focusAudit(page, "room-text-listening", 30);

  // Sound on (text mode) -> interviewer speaks; hold the "thinking" state with a delayed response.
  await page.getByRole("button", { name: "Turn sound on" }).click();
  trail.soundToggleAfterClick = await page.evaluate(() => ({ label: document.querySelector("footer button:last-child")?.textContent, buttons: [...document.querySelectorAll("footer button")].map((b) => `${b.textContent}|pressed=${b.getAttribute("aria-pressed")}`) }));
  await page.route("**/api/interview/turn", async (r) => {
    await new Promise((res) => setTimeout(res, 3500));
    await r.continue();
  });
  await page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));
  await page.locator("#answer").fill(ANSWER);
  // Enter while the interviewer is busy is silently ignored: prove it by typing during thinking.
  await page.locator("#answer").press("Enter");
  await page.getByText("Anna is thinking…").waitFor();
  await axe(page, "room-thinking");
  await contrast(page, "room-thinking");
  await page.locator("#answer").fill("typed while thinking");
  await page.locator("#answer").press("Enter");
  trail.enterWhileThinking = { draftStillThere: await page.locator("#answer").inputValue(), feedbackShown: await page.getByRole("alert").count() };
  await page.getByText("Anna is speaking").waitFor({ timeout: 30_000 });
  trail.speakingStatusSeen = true;
  await axe(page, "room-speaking");
  await ariaSnap(page, "room-speaking");
  await page.unroute("**/api/interview/turn");
  await listening(page);
  trail.liveAfterOneExchange = await page.evaluate(() => (window as unknown as { __live: { region: string; text: string; type: string; t: number }[] }).__live);
  await page.getByRole("button", { name: "Turn sound off" }).click();

  // End confirmation, keyboard only.
  const endBtn = page.getByRole("button", { name: "End", exact: true });
  await endBtn.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "End interview now" }).waitFor();
  trail.focusAfterEnterOnEnd = await activeDescription(page);
  trail.endConfirmAnnounced = await page.evaluate(() => (window as unknown as { __live: { text: string }[] }).__live.slice(-3).map((e) => e.text));
  await axe(page, "room-end-confirm");
  await ariaSnap(page, "room-end-confirm");
  await page.keyboard.press("Tab");
  trail.focusAfterTabFromLostFocus = await activeDescription(page);
  await page.getByRole("button", { name: "Keep going" }).focus();
  await page.keyboard.press("Enter");
  trail.focusAfterKeepGoing = await activeDescription(page);

  // Run to the end.
  await page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));
  const answers = await finishInterview(page);
  trail.answersGiven = answers;
  trail.focusOnClosing = await activeDescription(page);
  trail.titleClosing = await page.title();
  trail.closingLive = await page.evaluate(() => (window as unknown as { __live: { text: string }[] }).__live.slice(-4).map((e) => e.text));
  await axe(page, "closing-completed");
  await ariaSnap(page, "closing-completed");
  await contrast(page, "closing-completed");
  await focusAudit(page, "closing-completed", 5);
  save("note-room-keyboard-and-aria.json", trail);

  // Reload in same browser: closing screen again.
  await page.reload();
  await expect(page.getByText("What happens next")).toBeVisible();
  await context.close();
});

test("early end path and closing screen variant", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  const trail: Record<string, unknown> = {};
  await joinTextByKeyboard(page, seed.invites.early!.link, trail);
  await listening(page);
  await page.locator("#answer").fill(ANSWER);
  await page.locator("#answer").press("Enter");
  await listening(page);
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End interview now" }).click();
  await expect(page.getByText("What happens next")).toBeVisible();
  await axe(page, "closing-ended-early");
  await context.close();
});

test("reconnecting overlay", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  const trail: Record<string, unknown> = {};
  await joinTextByKeyboard(page, seed.invites.offline!.link, trail);
  await listening(page);
  await page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));
  await page.locator("#answer").focus();
  await context.setOffline(true);
  await page.getByText("Reconnecting…").waitFor({ timeout: 15_000 });
  trail.focusWhenOverlayAppears = await activeDescription(page);
  trail.liveWhenOffline = await page.evaluate(() => (window as unknown as { __live: { region: string; text: string }[] }).__live.map((e) => `${e.region}: ${e.text}`));
  await axe(page, "room-reconnecting");
  await ariaSnap(page, "room-reconnecting");
  await contrast(page, "room-reconnecting");
  // Can a keyboard user still reach controls while the overlay is up? Is the textarea hidden behind it?
  trail.overlayCovers = await page.evaluate(() => {
    const ov = document.querySelector('[role="alert"]')!.getBoundingClientRect();
    const ta = document.querySelector("#answer")!.getBoundingClientRect();
    const footer = document.querySelector("footer")!.getBoundingClientRect();
    const covers = (r: DOMRect) => r.top >= ov.top && r.bottom <= ov.bottom;
    return { overlay: [Math.round(ov.top), Math.round(ov.bottom)], textareaCovered: covers(ta), footerCovered: covers(footer), inertOrAriaHiddenBehind: !!document.querySelector("[inert],[aria-hidden=true] #answer") };
  });
  await context.setOffline(false);
  await page.getByText("Reconnecting…").waitFor({ state: "detached", timeout: 30_000 });
  await page.waitForTimeout(500);
  trail.liveAfterReconnect = await page.evaluate(() => (window as unknown as { __live: { region: string; text: string }[] }).__live.slice(-6).map((e) => `${e.region}: ${e.text}`));
  save("note-reconnect.json", trail);
  await context.close();
});

test("link-used screen (link already consumed, other browser)", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  await page.goto(seed.invites.main!.link);
  await expect(page.getByRole("heading", { name: "This link has already been used" })).toBeVisible();
  await axe(page, "link-used");
  await ariaSnap(page, "link-used");
  await context.close();
});
