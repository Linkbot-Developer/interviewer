import fs from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { activeDescription, ART, ariaSnap, axe, contrast, focusAudit, LIVE_LOG_SCRIPT, readSeed, save, targets } from "./lib";

// Wave 5: interviews are voice only unless the recruiter ticks "Allow typed answers" on the link.
// These checks use the two links 01-seed made without that option ("voiceonly", "voiceonlyroom").
test.skip(!["a11y-wave5", "a11y-wave7"].includes(process.env.A11Y_OUT ?? ""), "voice-only checks: run with A11Y_OUT=a11y-wave5|7");
// Fake camera and microphone so the device step and room can be audited without hardware (as in 05); the blocked state denies them explicitly.
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });
test.describe.configure({ mode: "serial" });
const seed = readSeed();
const notes: Record<string, unknown> = {};
test.afterAll(() => {
  const file = `${ART}/note-voiceonly.json`;
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  save("note-voiceonly.json", { ...old, ...notes });
});

async function ctxFor(browser: Browser, opts: { fakeDevices?: boolean; noSpeech?: boolean; denyDevices?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: opts.fakeDevices ? ["camera", "microphone"] : [] });
  await context.addInitScript({ content: LIVE_LOG_SCRIPT });
  if (opts.denyDevices) await context.addInitScript({ content: "navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));" });
  if (opts.noSpeech) await context.addInitScript({ content: "delete window.SpeechRecognition; delete window.webkitSpeechRecognition;" });
  return { context, page: await context.newPage() };
}

async function toDeviceStep(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.getByRole("heading", { name: /Check your camera/ }).waitFor();
}

test("voice-only lobby, notice step", async ({ browser }) => {
  const { context, page } = await ctxFor(browser);
  await page.goto(seed.invites.voiceonly!.link);
  await expect(page.getByRole("heading", { name: "Your interviewer is an AI" })).toBeVisible();
  const choices = await page.locator("h3", { hasText: "Your choices" }).locator("xpath=following-sibling::ul[1]").innerText();
  notes.noticeStep = { choices, hasTypeOption: /type your answers/i.test(choices), contactShown: /Contact /.test(choices) };
  await axe(page, "voiceonly-lobby-notice");
  await ariaSnap(page, "voiceonly-lobby-notice");
  await contrast(page, "voiceonly-lobby-notice");
  await targets(page, "voiceonly-lobby-notice");
  await focusAudit(page, "voiceonly-lobby-notice", 20);
  await context.close();
});

test("voice-only device step: no devices (blocked), initial, and the dead end for someone who cannot speak", async ({ browser }) => {
  const { context, page } = await ctxFor(browser, { denyDevices: true });
  await toDeviceStep(page, seed.invites.voiceonly!.link);
  const join = page.getByRole("button", { name: /Join interview|Joining/ });
  const intro = await page.locator("h2", { hasText: "Check your camera" }).locator("xpath=following-sibling::p[1]").innerText();
  notes.deviceInitial = {
    intro,
    joinDisabledAttr: await join.getAttribute("disabled"),
    joinAriaDisabled: await join.getAttribute("aria-disabled"),
    textOnlyButton: await page.getByRole("button", { name: "Join in text-only mode" }).count(),
    anyTextarea: await page.locator("textarea").count(),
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
    textRouteAvailable: (await page.getByRole("button", { name: "Join in text-only mode" }).count()) > 0,
    contactVisibleOnThisStep: /Contact|recruiter|adjustment/i.test(await page.locator("body").innerText()),
  };
  await axe(page, "voiceonly-lobby-devices-blocked");
  await ariaSnap(page, "voiceonly-lobby-devices-blocked");
  await contrast(page, "voiceonly-lobby-devices-blocked");
  await targets(page, "voiceonly-lobby-devices-blocked");
  await focusAudit(page, "voiceonly-lobby-devices-blocked", 14);
  await context.close();
});

test("voice-only device step: devices work (fake camera and microphone)", async ({ browser }) => {
  const { context, page } = await ctxFor(browser, { fakeDevices: true });
  await toDeviceStep(page, seed.invites.voiceonly!.link);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await expect(page.getByText("Working").first()).toBeVisible();
  await page.waitForTimeout(1500);
  notes.deviceOk = {
    joinEnabled: await page.getByRole("button", { name: "Join interview" }).isEnabled(),
    textOnlyButton: await page.getByRole("button", { name: "Join in text-only mode" }).count(),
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
  const { context, page } = await ctxFor(browser, { fakeDevices: true, noSpeech: true });
  await toDeviceStep(page, seed.invites.voiceonly!.link);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await page.waitForTimeout(1500);
  const banners = await page.locator(".banner").allInnerTexts();
  notes.noSpeechRecognition = { banners, joinDisabled: await page.getByRole("button", { name: /Join interview/ }).isDisabled(), textRoute: await page.getByRole("button", { name: "Join in text-only mode" }).count() };
  await axe(page, "voiceonly-lobby-no-stt");
  await contrast(page, "voiceonly-lobby-no-stt");
  await context.close();
});

test("voice-only room: no typing surface, captions and controls", async ({ browser }) => {
  const { context, page } = await ctxFor(browser, { fakeDevices: true });
  await toDeviceStep(page, seed.invites.voiceonlyroom!.link);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await expect(page.getByText("Working").first()).toBeVisible();
  await page.getByRole("button", { name: "Join interview" }).click();
  await page.getByText(/^(Your turn|Anna is|Listening)/).first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2000);
  notes.room = {
    title: await page.title(),
    focus: await activeDescription(page),
    h1: await page.locator("h1").allInnerTexts(),
    textareas: await page.locator("textarea").count(),
    footerButtons: await page.evaluate(() => [...document.querySelectorAll("footer button")].map((b) => `${(b.textContent ?? "").trim()} | aria-pressed=${b.getAttribute("aria-pressed")}`)),
    typeInsteadControl: await page.getByRole("button", { name: /Type instead/ }).count(),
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
