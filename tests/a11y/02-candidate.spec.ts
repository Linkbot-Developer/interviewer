import { expect, test, type Page } from "@playwright/test";
import { say } from "../../e2e/fake-speech";
import { ariaSnap, auditPage, axe, contrast, focusAudit } from "./audit";
import { activeDescription, ANSWER, clearLive, finishInterview, fresh, readLive, readSeed, save, sendAnswer, waitForTurn } from "./lib";

test.describe.configure({ mode: "serial" });
const seed = readSeed();

/** Consent, continue, camera and microphone, join, then sound off, using the keyboard only; records where focus lands after each step. */
async function joinByKeyboard(page: Page, link: string, trail: Record<string, unknown>) {
  await page.goto(link);
  await page.getByRole("checkbox").focus();
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "Continue to device check" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: /Check your camera/ }).waitFor();
  trail.focusAfterContinue = await activeDescription(page);
  trail.titleAfterContinue = await page.title();
  await page.getByRole("button", { name: "Turn on camera and microphone" }).focus();
  await page.keyboard.press("Enter");
  const join = page.getByRole("button", { name: "Join interview" });
  await expect(join).toBeEnabled();
  trail.focusAfterTurnOn = await activeDescription(page);
  await join.focus();
  await page.keyboard.press("Enter");
  const soundOff = page.getByRole("button", { name: "Sound off" });
  await soundOff.waitFor();
  trail.focusAfterJoin = await activeDescription(page);
  trail.titleInRoom = await page.title();
  await soundOff.focus();
  await page.keyboard.press("Enter");
}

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
  const { context, page } = await fresh(browser, { blockMic: true });
  const trail: Record<string, unknown> = {};
  await page.goto(seed.invites.lobby!.link);
  await expect(page.getByRole("heading", { name: "Your interviewer is an AI" })).toBeVisible();
  trail.titleNotice = await page.title();
  await auditPage(page, "lobby-notice", 20);

  trail.stepIndicator = await page.evaluate(() => [...document.querySelectorAll('ol[aria-label="Steps"] li')].map((li) => ({ text: li.textContent, ariaCurrent: li.getAttribute("aria-current"), classes: li.className })));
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
  await auditPage(page, "lobby-devices-initial", 20);

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole("button", { name: "Turn on camera and microphone" }).focus();
  await clearLive(page);
  await page.keyboard.press("Enter");
  await expect(page.getByText(/We cannot use your microphone/)).toBeVisible();
  trail.focusAfterEnableDevicesBlocked = await activeDescription(page);
  trail.liveEventsAfterEnableDevicesBlocked = await readLive(page);
  await axe(page, "lobby-devices-blocked");
  await ariaSnap(page, "lobby-devices-blocked");
  await contrast(page, "lobby-devices-blocked");

  await page.getByRole("button", { name: "Back" }).focus();
  await page.keyboard.press("Enter");
  trail.focusAfterBack = await activeDescription(page);
  save("note-lobby-keyboard.json", trail);
  await context.close();
});

test("room: states, focus, live regions, End confirmation, closing", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  const trail: Record<string, unknown> = {};
  await joinByKeyboard(page, seed.invites.main!.link, trail);
  await waitForTurn(page);
  trail.titleListening = await page.title();
  trail.headings = await page.evaluate(() => [...document.querySelectorAll("h1,h2,h3")].map((h) => h.tagName + " " + h.textContent));
  trail.focusWhenListening = await activeDescription(page);
  trail.landmarks = await page.evaluate(() =>
    ["header", "main", "footer", "form", "section[aria-label]", "aside"].map((s) => ({ s, n: document.querySelectorAll(s).length })),
  );
  trail.timerMarkup = await page.evaluate(() => document.querySelector('[aria-label="Elapsed time"]')?.outerHTML.slice(0, 200));
  trail.progressMarkup = await page.evaluate(() => document.querySelector("header ol")?.outerHTML.slice(0, 600));
  trail.toggleButtons = await page.evaluate(() => [...document.querySelectorAll("footer button")].map((b) => ({ label: b.textContent, pressed: b.getAttribute("aria-pressed") })));
  trail.captionScrollable = await page.evaluate(() => {
    const p = document.querySelector("p[aria-live]") as HTMLElement;
    return { scrollHeight: p.scrollHeight, clientHeight: p.clientHeight, tabbable: p.tabIndex >= 0, overflowY: getComputedStyle(p).overflowY };
  });

  await auditPage(page, "room-listening", 30);

  await page.getByRole("button", { name: "Sound off" }).click();
  trail.soundToggleAfterClick = await page.evaluate(() => ({ label: document.querySelector("footer button:last-child")?.textContent, buttons: [...document.querySelectorAll("footer button")].map((b) => `${b.textContent}|pressed=${b.getAttribute("aria-pressed")}`) }));
  await page.route("**/api/interview/turn", async (r) => {
    await new Promise((res) => setTimeout(res, 3500));
    await r.continue();
  });
  await clearLive(page);
  await say(page, ANSWER);
  await page.getByText("Anna is thinking…").waitFor();
  await axe(page, "room-thinking");
  await contrast(page, "room-thinking");
  await page.getByText("Anna is speaking").waitFor({ timeout: 30_000 });
  trail.speakingStatusSeen = true;
  await axe(page, "room-speaking");
  await ariaSnap(page, "room-speaking");
  await page.unroute("**/api/interview/turn");
  await waitForTurn(page);
  trail.liveAfterOneExchange = await readLive(page);
  await page.getByRole("button", { name: "Sound off" }).click();

  const endBtn = page.getByRole("button", { name: "End", exact: true });
  await endBtn.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "End interview now" }).waitFor();
  trail.focusAfterEnterOnEnd = await activeDescription(page);
  trail.endConfirmAnnounced = (await readLive(page)).slice(-3).map((e) => e.text);
  await axe(page, "room-end-confirm");
  await ariaSnap(page, "room-end-confirm");
  await page.keyboard.press("Tab");
  trail.focusAfterTabFromLostFocus = await activeDescription(page);
  await page.getByRole("button", { name: "Keep going" }).focus();
  await page.keyboard.press("Enter");
  trail.focusAfterKeepGoing = await activeDescription(page);

  await clearLive(page);
  trail.answersGiven = await finishInterview(page);
  trail.focusOnClosing = await activeDescription(page);
  trail.titleClosing = await page.title();
  trail.closingLive = (await readLive(page)).slice(-4).map((e) => e.text);
  await axe(page, "closing-completed");
  await ariaSnap(page, "closing-completed");
  await contrast(page, "closing-completed");
  await focusAudit(page, "closing-completed", 5);
  save("note-room-keyboard-and-aria.json", trail);

  await page.reload();
  await expect(page.getByText("What happens next")).toBeVisible();
  await context.close();
});

test("early end path and closing screen variant", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  const trail: Record<string, unknown> = {};
  await joinByKeyboard(page, seed.invites.early!.link, trail);
  await waitForTurn(page);
  await sendAnswer(page, ANSWER);
  await waitForTurn(page);
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("button", { name: "End interview now" }).click();
  await expect(page.getByText("What happens next")).toBeVisible();
  await axe(page, "closing-ended-early");
  await context.close();
});

test("reconnecting overlay", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  const trail: Record<string, unknown> = {};
  await joinByKeyboard(page, seed.invites.offline!.link, trail);
  await waitForTurn(page);
  await clearLive(page);
  await page.getByRole("button", { name: "Mute" }).focus();
  await context.setOffline(true);
  await page.getByText("Reconnecting…").waitFor({ timeout: 15_000 });
  trail.focusWhenOverlayAppears = await activeDescription(page);
  trail.liveWhenOffline = (await readLive(page)).map((e) => `${e.region}: ${e.text}`);
  await axe(page, "room-reconnecting");
  await ariaSnap(page, "room-reconnecting");
  await contrast(page, "room-reconnecting");
  trail.overlayCovers = await page.evaluate(() => {
    const ov = document.querySelector('[role="alert"]')!.getBoundingClientRect();
    const footer = document.querySelector("footer")!.getBoundingClientRect();
    const covers = (r: DOMRect) => r.top >= ov.top && r.bottom <= ov.bottom;
    return { overlay: [Math.round(ov.top), Math.round(ov.bottom)], footerCovered: covers(footer), inertBehind: !!document.querySelector("[inert]") };
  });
  await context.setOffline(false);
  await page.getByText("Reconnecting…").waitFor({ state: "detached", timeout: 30_000 });
  await page.waitForTimeout(500);
  trail.liveAfterReconnect = (await readLive(page)).slice(-6).map((e) => `${e.region}: ${e.text}`);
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
