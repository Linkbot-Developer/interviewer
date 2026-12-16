import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { AUTH_FILE, createInvite, createJob, expect, openDisclosure, person, publishGuide, sendAnswer, test } from "./support";

// Interview recording, end to end in Chrome: an administrator turns recording on for a job, the candidate sees it in the
// notice, joins by voice with a fake camera and microphone, answers by typing (an adjustment), and the recruiter then
// plays the recording beside the transcript and jumps to a turn.
//
// Runs only with RECORDING_E2E=1 (disk storage) or RECORDING_E2E=r2 (the R2 bucket in R2_*), which also gives the test
// server legal sign-off
// (playwright.config.ts). The default suite is unchanged. Server speech must be configured (it is required for recording).

test.skip(!process.env.RECORDING_E2E, "set RECORDING_E2E=1 to run the recording journey");

const FFMPEG = path.resolve(__dirname, "../node_modules/ffmpeg-static/ffmpeg");
test.use({ storageState: AUTH_FILE });

test("R1 a recorded interview plays back beside its transcript", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "desktop only");
  test.setTimeout(240_000);
  const jobId = await createJob(page, "Recorded Frontend Engineer");
  await publishGuide(page);

  // The administrator's switch, in Job settings.
  await openDisclosure(page, "Job settings");
  // A card option: the radio input sits under its card, so the card (its label) is what is clicked.
  await page.getByRole("radio", { name: /^Record/ }).check({ force: true });
  await expect(page.getByRole("radio", { name: /^Record/ })).toBeChecked();
  await page.getByRole("button", { name: "Save recording setting" }).click();
  await expect(page.getByText("Applies to candidates who join from now on.")).toBeVisible();

  const who = person(info, "recorded");
  const link = await createInvite(page, jobId, who);

  // The candidate: Chrome's fake camera, and a silent microphone so that any sound in the recording is the interviewer's
  // voice, which the recorder mixes in from the server speech. Granted without a prompt.
  const silence = path.join(info.outputDir, "silence.wav");
  fs.mkdirSync(info.outputDir, { recursive: true });
  execFileSync(FFMPEG, ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "120", silence]);
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${silence}`, "--autoplay-policy=no-user-gesture-required"],
  });
  const base = info.project.use.baseURL!;
  const ctx = await browser.newContext({ baseURL: base, permissions: ["camera", "microphone"] });
  // The candidate's own address, on requests to the app only: added to the upload to R2 it would make the browser ask R2
  // to allow that header too, which the bucket rightly refuses.
  await ctx.route(`${base}/**`, (r) => r.continue({ headers: { ...r.request().headers(), "x-forwarded-for": "10.9.9.9" } }));
  const cand = await ctx.newPage();
  const recordingCalls: string[] = [];
  cand.on("response", (r) => {
    if (r.url().includes("/api/interview/recording/") || r.url().includes(".r2.cloudflarestorage.com/")) recordingCalls.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`);
  });
  cand.on("requestfailed", (r) => {
    if (r.url().includes(".r2.cloudflarestorage.com/")) recordingCalls.push(`${r.method()} ${new URL(r.url()).pathname} failed`);
  });
  await cand.goto(link);
  await expect(cand.getByText(/This interview is recorded/).first()).toBeVisible();
  await cand.getByRole("checkbox").check();
  await cand.getByRole("button", { name: "Continue to device check" }).click();
  await cand.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await cand.getByRole("button", { name: "Join interview" }).click();
  await expect(cand.getByText("Recording", { exact: true })).toBeVisible({ timeout: 30_000 });

  // Answer two questions by typing, then end the interview.
  await cand.getByRole("button", { name: "Type instead" }).click();
  for (let i = 0; i < 2; i++) {
    await cand.getByText("Your turn. Type your answer.").waitFor({ timeout: 60_000 });
    await sendAnswer(cand, `Answer ${i + 1}: I would reproduce the problem first, then write a regression test, then fix it, and check it with the team.`);
  }
  await cand.getByText("Your turn. Type your answer.").waitFor({ timeout: 60_000 });
  await cand.getByRole("button", { name: "End", exact: true }).click();
  await cand.getByRole("button", { name: "End interview now" }).click();
  await cand.getByRole("heading", { name: /^Thank you, / }).waitFor({ timeout: 30_000 });
  // The last piece uploads from the closing page.
  await expect(cand.getByText(/Saving the last part of the recording/)).toBeHidden({ timeout: 30_000 });
  await expect(cand.getByText(/could not be saved/)).toHaveCount(0);
  expect(recordingCalls.some((c) => c.startsWith("POST /api/interview/recording/complete 200")), recordingCalls.join("\n")).toBe(true);
  expect(recordingCalls.filter((c) => !/ 2\d\d$/.test(c)), recordingCalls.join("\n")).toEqual([]);
  await browser.close();

  // The recruiter: the processed recording, beside the transcript.
  await page.goto(`/dashboard/jobs/${jobId}`);
  const row = page.getByRole("listitem").filter({ hasText: who.email });
  await row.getByRole("link", { name: /Review|View/ }).click();
  await openDisclosure(page, "Recording and transcript");
  const video = page.getByLabel("Interview recording");
  await expect(video).toBeVisible();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => (Number.isFinite(v.duration) ? v.duration : 0)), { timeout: 30_000 }).toBeGreaterThan(5);
  // The last piece may still be processing when the page opens: the page updates itself until it is in.
  await expect(page.getByText(/still being saved or processed/)).toHaveCount(0, { timeout: 60_000 });
  await page.getByRole("button", { name: /^Play the recording from / }).nth(1).click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 }).toBeGreaterThan(0.5);
  await expect(page.locator("li[aria-current='true']")).toHaveCount(1);
  // It plays on from the seek. Chrome's built-in HLS player failed exactly here (DEMUXER_ERROR_COULD_NOT_PARSE).
  const from = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await video.evaluate((v: HTMLVideoElement) => {
    v.muted = true;
    return v.play();
  });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 }).toBeGreaterThan(from + 1);
  expect(await video.evaluate((v: HTMLVideoElement) => v.error?.message ?? null)).toBeNull();

  // The interviewer's voice is in the recording: the microphone was silent, so the recording has sound only if the
  // recorder mixed in the server speech. All of it is measured, as when the first reply is late the greeting is too.
  // Through the recruiter's download (an MP4 joined from the pieces), so this works for any store.
  const candidateId = page.url().split("/").pop()!.split("?")[0]!;
  const download = await page.request.get(`/api/candidates/${candidateId}/recording/download`);
  expect(download.status()).toBe(200);
  const file = path.join(info.outputDir, "recording.mp4");
  fs.writeFileSync(file, await download.body());
  const meanDb = (from: number, seconds: number) => {
    const res = spawnSync(FFMPEG, ["-hide_banner", "-ss", String(from), "-t", String(seconds), "-i", file, "-af", "volumedetect", "-vn", "-f", "null", "-"], { encoding: "utf8" });
    return Number(/mean_volume: (-?[\d.]+) dB/.exec(res.stderr)?.[1] ?? "-91");
  };
  expect(meanDb(0, 3600)).toBeGreaterThan(-45);
});
