import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { activeDescription, ART, ariaSnap, axe, contrast, expectNoTypingUi, focusAudit, fresh, readSeed, save, targets } from "./lib";

// Interviews are voice only. These checks use the two links 01-seed made for them ("voiceonly", "voiceonlyroom").
test.skip(!["a11y-wave5", "a11y-wave7"].includes(process.env.A11Y_OUT ?? ""), "voice-only checks: run with A11Y_OUT=a11y-wave5|7");
test.describe.configure({ mode: "serial" });
const seed = readSeed();
const notes: Record<string, unknown> = {};
test.afterAll(() => {
  const file = `${ART}/note-voiceonly.json`;
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  save("note-voiceonly.json", { ...old, ...notes });
});

async function toDeviceStep(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.getByRole("heading", { name: /Check your camera/ }).waitFor();
}

test("voice-only lobby, notice step", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  await page.goto(seed.invites.voiceonly!.link);
  await expect(page.getByRole("heading", { name: "Your interviewer is an AI" })).toBeVisible();
  const choices = await page.locator("h3", { hasText: "Your choices" }).locator("xpath=following-sibling::ul[1]").innerText();
  expect.soft(choices, "the notice offers no typed answers").not.toMatch(/type your answers/i);
  notes.noticeStep = { choices, contactShown: /Contact /.test(choices) };
  await axe(page, "voiceonly-lobby-notice");
  await ariaSnap(page, "voiceonly-lobby-notice");
  await contrast(page, "voiceonly-lobby-notice");
  await targets(page, "voiceonly-lobby-notice");
  await focusAudit(page, "voiceonly-lobby-notice", 20);
  await context.close();
});

test("voice-only device step: no devices (blocked), initial, and the dead end for someone who cannot speak", async ({ browser }) => {
  const { context, page } = await fresh(browser, { blockMic: true });
  await toDeviceStep(page, seed.invites.voiceonly!.link);
  const join = page.getByRole("button", { name: /Join interview|Joining/ });
  const intro = await page.locator("h2", { hasText: "Check your camera" }).locator("xpath=following-sibling::p[1]").innerText();
  await expectNoTypingUi(page);
  notes.deviceInitial = {
    intro,
    joinDisabledAttr: await join.getAttribute("disabled"),
    joinAriaDisabled: await join.getAttribute("aria-disabled"),
    focusAfterLanding: await activeDescription(page),
  };
  await axe(page, "voiceonly-lobby-devices-initial");
  await ariaSnap(page, "voiceonly-lobby-devices-initial");
  await contrast(page, "voiceonly-lobby-devices-initial");

  await page.getByRole("button", { name: "Turn on camera and microphone" }).focus();
  await page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  const banner = await page.locator(".banner").allInnerTexts();
  notes.deviceBlockedAnnouncement = {
    liveEventsAfterPress: await page.evaluate(() => (window as unknown as { __live: { region: string; text: string }[] }).__live.map((e) => `${e.region}: ${e.text.slice(0, 90)}`)),
    bannerRoleOrLive: await page.locator(".banner").first().evaluate((e) => ({ role: e.getAttribute("role"), live: e.getAttribute("aria-live"), insideLive: !!e.closest("[aria-live],[role=status],[role=alert]") })),
  };
  notes.deviceBlocked = {
    focusAfterEnable: await activeDescription(page),
    banners: banner,
    joinStillDisabled: await join.isDisabled(),
    reasonShownNearJoin: banner.length > 0,
    contactVisibleOnThisStep: /Contact|recruiter|adjustment/i.test(await page.locator("body").innerText()),
  };
  await expectNoTypingUi(page);
  await axe(page, "voiceonly-lobby-devices-blocked");
  await ariaSnap(page, "voiceonly-lobby-devices-blocked");
  await contrast(page, "voiceonly-lobby-devices-blocked");
  await targets(page, "voiceonly-lobby-devices-blocked");
  await focusAudit(page, "voiceonly-lobby-devices-blocked", 14);
  await context.close();
});

test("voice-only device step: devices work (fake camera and microphone)", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  await toDeviceStep(page, seed.invites.voiceonly!.link);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await expect(page.getByText("Working").first()).toBeVisible();
  await page.waitForTimeout(1500);
  await expectNoTypingUi(page);
  notes.deviceOk = {
    joinEnabled: await page.getByRole("button", { name: "Join interview" }).isEnabled(),
    meter: await page.evaluate(() => {
      const m = document.querySelector("[role=meter]");
      return m && { label: m.getAttribute("aria-label"), now: m.getAttribute("aria-valuenow") };
    }),
  };
  await axe(page, "voiceonly-lobby-devices-ok");
  await ariaSnap(page, "voiceonly-lobby-devices-ok");
  await contrast(page, "voiceonly-lobby-devices-ok");
  await targets(page, "voiceonly-lobby-devices-ok");
  await context.close();
});

test("voice-only device step: browser without speech recognition", async ({ browser }) => {
  const { context, page } = await fresh(browser, { noSpeech: true });
  await toDeviceStep(page, seed.invites.voiceonly!.link);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await page.waitForTimeout(1500);
  const banners = await page.locator(".banner").allInnerTexts();
  await expectNoTypingUi(page);
  notes.noSpeechRecognition = { banners, joinDisabled: await page.getByRole("button", { name: /Join interview/ }).isDisabled() };
  await axe(page, "voiceonly-lobby-no-stt");
  await contrast(page, "voiceonly-lobby-no-stt");
  await context.close();
});

test("voice-only room: no typing surface, captions and controls", async ({ browser }) => {
  const { context, page } = await fresh(browser);
  await toDeviceStep(page, seed.invites.voiceonlyroom!.link);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await expect(page.getByText("Working").first()).toBeVisible();
  await page.getByRole("button", { name: "Join interview" }).click();
  await page.getByText(/^(Your turn|Anna is|Listening)/).first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2000);
  await expectNoTypingUi(page);
  notes.room = {
    title: await page.title(),
    focus: await activeDescription(page),
    h1: await page.locator("h1").allInnerTexts(),
    footerButtons: await page.evaluate(() => [...document.querySelectorAll("footer button")].map((b) => `${(b.textContent ?? "").trim()} | aria-pressed=${b.getAttribute("aria-pressed")}`)),
    captionsRegion: await page.locator("[aria-label='Live captions'], [aria-label='Captions']").count(),
    captionTextSample: ((await page.locator("[aria-label='Caption text']").first().textContent().catch(() => "")) ?? "").slice(0, 120),
    hiddenPoliteRegionPresent: await page.locator(".sr-only[aria-live=polite]").count(),
    statusText: await page.locator("[role=status]").first().textContent(),
  };
  await axe(page, "voiceonly-room");
  await ariaSnap(page, "voiceonly-room");
  await contrast(page, "voiceonly-room");
  await targets(page, "voiceonly-room");
  await focusAudit(page, "voiceonly-room", 12);
  await context.close();
});
