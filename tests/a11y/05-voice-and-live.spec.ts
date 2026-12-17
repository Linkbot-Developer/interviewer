import { expect, test } from "@playwright/test";
import { auditPage } from "./audit";
import { ANSWER, clearLive, fresh, inviteLink, joinVoice, readLive, readSeed, save, sendAnswer } from "./lib";

test.describe.configure({ mode: "serial" });
const seed = readSeed();
const notes: Record<string, unknown> = {};

test("device step with working devices, then the voice-mode room controls", async ({ browser }) => {
  const link = await inviteLink(browser, seed.jobId, "Candidate Voice", `voice${Date.now()}@example.com`);

  const { context: ctx, page } = await fresh(browser);
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await clearLive(page);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await expect(page.getByText("Working").first()).toBeVisible();
  await page.waitForTimeout(1500);
  notes.lobbyDevicesOk = {
    liveEvents: (await readLive(page)).length,
    meter: await page.evaluate(() => { const m = document.querySelector("[role=meter]"); return m && { label: m.getAttribute("aria-label"), now: m.getAttribute("aria-valuenow") }; }),
    previewVideoHasCaptionsTrack: await page.evaluate(() => !!document.querySelector("video track")),
    micStatusText: await page.locator("text=/We can hear you|Say something/").first().textContent(),
  };
  await auditPage(page, "lobby-devices-ok");

  await page.getByRole("button", { name: "Join interview" }).click();
  await page.getByText(/^(Your turn|Anna is)/).first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  notes.voiceRoom = {
    footerButtons: await page.evaluate(() => [...document.querySelectorAll("footer button")].map((b) => `${b.textContent} | aria-pressed=${b.getAttribute("aria-pressed")}`)),
    hasSoundOffControl: (await page.getByRole("button", { name: "Sound off" }).count()) > 0,
    status: await page.locator("[role=status]").first().textContent(),
    notice: await page.locator("section[aria-label='Live captions'] + p, [role=status].bg-amber-300\\/10").allTextContents(),
    selfViewVideo: await page.evaluate(() => [...document.querySelectorAll("video")].map((v) => ({ muted: v.muted, hasTrack: !!v.querySelector("track"), hidden: getComputedStyle(v).display === "none" }))),
  };
  await auditPage(page, "room-voice", 12);
  const mute = page.getByRole("button", { name: "Mute" });
  if (await mute.count()) {
    const before = [await mute.textContent(), await mute.getAttribute("aria-pressed")];
    await mute.click();
    const after = await page.evaluate(() => { const b = [...document.querySelectorAll("footer button")].find((x) => /mute/i.test(x.textContent ?? "")); return [b?.textContent, b?.getAttribute("aria-pressed")]; });
    notes.muteToggle = { before, after };
  }
  await ctx.close();
});

test("live-region volume per reply with sound off", async ({ browser }) => {
  const link = await inviteLink(browser, seed.jobId, "Candidate Flood", `flood${Date.now()}@example.com`);
  const { context: ctx, page } = await fresh(browser);
  await joinVoice(page, link);
  await page.getByText(/^Your turn/).first().waitFor();
  const perReply: object[] = [];
  for (let i = 0; i < 3; i++) {
    await clearLive(page);
    await sendAnswer(page, ANSWER);
    await page.getByText(/^Your turn/).first().waitFor();
    await page.waitForTimeout(300);
    const log = await readLive(page);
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
