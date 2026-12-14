import { expect, test } from "@playwright/test";
import { ariaSnap, axe, contrast, createInvite, focusAudit, LIVE_LOG_SCRIPT, login, readSeed, save, targets, ANSWER } from "./lib";

// Fake camera and microphone so the device step and the voice room can be audited without hardware.
test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  permissions: ["camera", "microphone"],
});
test.describe.configure({ mode: "serial" });
const seed = readSeed();
const notes: Record<string, unknown> = {};

test("device step with working devices, then the voice-mode room controls", async ({ browser }) => {
  const rc = await browser.newContext();
  const rp = await rc.newPage();
  await login(rp);
  const link = await createInvite(rp, seed.jobId, "Candidate Voice", `voice${Date.now()}@example.com`);
  await rc.close();

  const ctx = await browser.newContext({ permissions: ["camera", "microphone"] });
  await ctx.addInitScript({ content: LIVE_LOG_SCRIPT });
  const page = await ctx.newPage();
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await expect(page.getByText("Working").first()).toBeVisible();
  await page.waitForTimeout(1500);
  notes.lobbyDevicesOk = {
    liveEvents: await page.evaluate(() => (window as unknown as { __live: unknown[] }).__live.length),
    meter: await page.evaluate(() => { const m = document.querySelector("[role=meter]"); return m && { label: m.getAttribute("aria-label"), now: m.getAttribute("aria-valuenow") }; }),
    previewVideoHasCaptionsTrack: await page.evaluate(() => !!document.querySelector("video track")),
    micStatusText: await page.locator("text=/We can hear you|Say something/").first().textContent(),
  };
  await axe(page, "lobby-devices-ok");
  await ariaSnap(page, "lobby-devices-ok");
  await contrast(page, "lobby-devices-ok");
  await targets(page, "lobby-devices-ok");

  await page.getByRole("button", { name: "Join interview" }).click();
  await page.getByText(/^(Your turn|Anna is)/).first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  notes.voiceRoom = {
    footerButtons: await page.evaluate(() => [...document.querySelectorAll("footer button")].map((b) => `${b.textContent} | aria-pressed=${b.getAttribute("aria-pressed")}`)),
    hasSoundOffControl: (await page.getByRole("button", { name: /Turn sound (off|on)/ }).count()) > 0,
    status: await page.locator("[role=status]").first().textContent(),
    notice: await page.locator("section[aria-label='Live captions'] + p, [role=status].bg-amber-300\\/10").allTextContents(),
    selfViewVideo: await page.evaluate(() => [...document.querySelectorAll("video")].map((v) => ({ muted: v.muted, hasTrack: !!v.querySelector("track"), hidden: getComputedStyle(v).display === "none" }))),
  };
  await axe(page, "room-voice");
  await ariaSnap(page, "room-voice");
  await contrast(page, "room-voice");
  await targets(page, "room-voice");
  await focusAudit(page, "room-voice", 12);
  // toggle semantic: label changes AND aria-pressed flips
  const mute = page.getByRole("button", { name: "Mute" });
  if (await mute.count()) {
    const before = [await mute.textContent(), await mute.getAttribute("aria-pressed")];
    await mute.click();
    const after = await page.evaluate(() => { const b = [...document.querySelectorAll("footer button")].find((x) => /mute/i.test(x.textContent ?? "")); return [b?.textContent, b?.getAttribute("aria-pressed")]; });
    notes.muteToggle = { before, after };
  }
  await ctx.close();
});

test("live-region volume per reply with sound off (the default in text mode)", async ({ browser }) => {
  const rc = await browser.newContext();
  const rp = await rc.newPage();
  await login(rp);
  const link = await createInvite(rp, seed.jobId, "Candidate Flood", `flood${Date.now()}@example.com`);
  await rc.close();
  const ctx = await browser.newContext();
  await ctx.addInitScript({ content: LIVE_LOG_SCRIPT });
  const page = await ctx.newPage();
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.getByRole("button", { name: "Join in text-only mode" }).click();
  await page.locator("#answer").waitFor();
  await page.getByText(/^Your turn/).first().waitFor();
  const perReply: object[] = [];
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));
    await page.locator("#answer").fill(ANSWER);
    await page.locator("#answer").press("Enter");
    await page.waitForTimeout(400);
    await page.getByText(/^Your turn/).first().waitFor();
    await page.waitForTimeout(300);
    const log = await page.evaluate(() => (window as unknown as { __live: { region: string; text: string; t: number }[] }).__live);
    const caption = log.filter((e) => e.region === "aria-live=polite");
    perReply.push({
      reply: i + 1,
      captionRegionUpdates: caption.length,
      statusRegionUpdates: log.filter((e) => e.region === "status").length,
      distinctCaptionTexts: new Set(caption.map((e) => e.text)).size,
      lastCaption: caption.at(-1)?.text.slice(0, 120),
      captionUpdateTimesMs: caption.map((e) => e.t - log[0]!.t),
    });
  }
  notes.liveVolumeSoundOff = perReply;
  save("note-live-volume.json", notes);
  await ctx.close();
});

test.afterAll(() => save("note-voice-and-live.json", notes));
