import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { say } from "./fake-speech";
import { ANSWERS, AUTH_FILE, captionOf, createInvite, ensureJob, expect, person, test } from "./support";

test.use({ storageState: AUTH_FILE });

/**
 * Holds the browser's own speech: each sentence Anna says stays "playing" until the test calls window.__endSpeech(), so the
 * speaking phase can be looked at with the sound on. (The suite has no server voice; the room then speaks through the browser.)
 */
function holdSpeech() {
  const held: SpeechSynthesisUtterance[] = [];
  const end = (u: SpeechSynthesisUtterance) => u.onend?.call(u, new Event("end") as SpeechSynthesisEvent);
  speechSynthesis.speak = (u) => void held.push(u);
  speechSynthesis.cancel = () => held.splice(0).forEach(end);
  (window as unknown as { __endSpeech: () => number }).__endSpeech = () => {
    const n = held.length;
    held.splice(0).forEach(end);
    return n;
  };
}

const READY = "Your turn. Anna is listening.";

/** Lets Anna finish every sentence of the current reply. */
async function finishSpeaking(page: Page, pill: Locator) {
  await expect(async () => {
    await page.evaluate(() => (window as unknown as { __endSpeech: () => number }).__endSpeech());
    await expect(pill).toHaveText(READY, { timeout: 500 });
  }).toPass({ timeout: 30_000 });
}

// ROOM_SHOTS=<folder> also saves the room in each phase, at 1440 wide (desktop project) and 390 wide (mobile project).
const shotsDir = process.env.ROOM_SHOTS;

test("R1 the room shows one phase at a time with no stale caption; toggles say when they are pressed; End asks first", async ({ page, anon }, info) => {
  const jobId = await ensureJob(page, info);
  const link = await createInvite(page, jobId, person(info, "room"));
  const ctx = await anon();
  await ctx.addInitScript(holdSpeech);
  const cand = await ctx.newPage();
  if (shotsDir && info.project.name === "mobile") await cand.setViewportSize({ width: 390, height: 844 });
  const shot = async (name: string) => {
    if (!shotsDir) return;
    // Let the 200 ms colour transitions and the enter animation finish first.
    await cand.waitForTimeout(400);
    await cand.screenshot({ path: path.join(shotsDir, `room-${name}-${cand.viewportSize()!.width}.png`) });
  };

  // Lobby to room with the sound left on.
  await cand.goto(link);
  await cand.getByRole("checkbox").check();
  await cand.getByRole("button", { name: "Continue to device check" }).click();
  await cand.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await cand.getByRole("button", { name: "Join interview" }).click();

  const pill = cand.getByLabel("Live captions").getByRole("status").first();
  const caption = cand.getByRole("group", { name: "Caption text" });
  const meter = cand.locator("[data-meter]");

  // Speaking: the caption is what Anna has started to say.
  await expect(pill).toHaveText("Anna is speaking", { timeout: 30_000 });
  await expect(caption).toContainText("Hello Priya");
  await shot("speaking");
  await finishSpeaking(cand, pill);
  const firstQuestion = (await captionOf(cand).innerText()).trim();
  expect(firstQuestion).toContain("Hello Priya");

  // Listening: a listening state and a live microphone level, never Anna's words.
  await expect(caption).toHaveText("Speak your answer. Your words appear here.");
  await expect(meter).toBeVisible();

  // While the candidate speaks, their words; then, while Anna thinks, nothing but that. The answer is held at the server
  // door so the thinking phase lasts long enough to look at. (Before the fix, Anna's previous question came back here.)
  // One request only: removing the route while it waits would hand the request on twice.
  await cand.route(
    "**/api/interview/turn",
    async (route) => {
      await new Promise((r) => setTimeout(r, 4000));
      await route.continue();
    },
    { times: 1 },
  );
  await say(cand, ANSWERS[0]!);
  await expect(caption).toContainText("You");
  await expect(caption).toContainText("I am a frontend engineer");
  await shot("listening");
  await expect(pill).toHaveText("Anna is thinking…");
  await expect(caption).toHaveText("");
  await expect(captionOf(cand)).toHaveText("");
  await expect(meter).toHaveCount(0);
  await shot("thinking");

  // The next reply starts from nothing: neither the old question nor the answer.
  await expect(pill).toHaveText("Anna is speaking", { timeout: 20_000 });
  await expect(caption).not.toContainText("Hello Priya");
  await expect(caption).not.toContainText("I am a frontend engineer");
  await finishSpeaking(cand, pill);
  expect((await captionOf(cand).innerText()).trim()).not.toBe(firstQuestion);

  // Mute keeps its name; aria-pressed and the icon change, and nothing listens while it is pressed.
  const mute = cand.getByRole("button", { name: "Mute", exact: true });
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await expect(mute.locator("svg")).toHaveAttribute("data-icon", "mic");
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(mute.locator("svg")).toHaveAttribute("data-icon", "mic-off");
  await expect(pill).toHaveText("You are muted");
  await expect(meter).toHaveCount(0);
  await expect(say(cand, "This must not be heard.")).rejects.toThrow(/No speech recogniser is listening/);
  await shot("muted");
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  await expect(pill).toHaveText(READY);

  const camera = cand.getByRole("button", { name: "Camera off", exact: true });
  await camera.click();
  await expect(camera).toHaveAttribute("aria-pressed", "true");
  await expect(camera.locator("svg")).toHaveAttribute("data-icon", "cam-off");
  await camera.click();
  await expect(camera).toHaveAttribute("aria-pressed", "false");

  // With the sound off the question stays on screen while the candidate answers: captions are then the only way to get it.
  const sound = cand.getByRole("button", { name: "Sound off", exact: true });
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await expect(sound.locator("svg")).toHaveAttribute("data-icon", "vol-off");
  await expect(caption).toContainText("Anna asked");

  // End asks first. Keep going and Escape close the question, and focus goes back to End.
  const end = cand.getByRole("button", { name: "End", exact: true });
  const endNow = cand.getByRole("button", { name: "End interview now" });
  await expect(end).toHaveAttribute("aria-expanded", "false");
  await end.click();
  await expect(end).toHaveAttribute("aria-expanded", "true");
  await expect(cand.getByRole("group", { name: "End the interview?" })).toContainText("the recruiter gets the answers you gave so far");
  await expect(cand.getByRole("button", { name: "Keep going" })).toBeFocused();
  await shot("end-confirm");
  await cand.keyboard.press("Enter");
  await expect(endNow).toHaveCount(0);
  await expect(end).toBeFocused();
  await end.click();
  await cand.keyboard.press("Escape");
  await expect(endNow).toHaveCount(0);
  await end.click();
  await endNow.click();
  await expect(cand.getByRole("heading", { name: /^Thank you/ })).toBeVisible();
});
