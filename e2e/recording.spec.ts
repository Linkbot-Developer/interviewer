import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { fakeSpeechRecognition } from "./fake-speech";
import { AUTH_FILE, createInvite, createJob, expect, openDisclosure, person, publishGuide, sendAnswer, test } from "./support";

// Interview recording, end to end in Chrome: every AI interview is recorded once the server is ready (there is no switch),
// the candidate sees it in the notice, joins by voice with a fake camera and microphone, answers by speaking
// (e2e/fake-speech.ts), and the recruiter then plays the recording beside the transcript, jumps to a turn, and downloads the
// one MP4 file that holds the camera, the candidate's voice and the interviewer's voice.
//
// Runs only with RECORDING_E2E=1 (disk storage) or RECORDING_E2E=r2 (the R2 bucket in R2_*), which also gives the test
// server legal sign-off (playwright.config.ts). The default suite is unchanged. Server speech must be configured (it is
// required for recording), but no speech service is called: the candidate's browser gets the interviewer's voice from a
// local tone and never reaches /api/stt, so a placeholder key (ELEVENLABS_API_KEY=e2e-placeholder) is enough.

test.skip(!process.env.RECORDING_E2E, "set RECORDING_E2E=1 to run the recording journey");

const FFMPEG = path.resolve(__dirname, "../node_modules/ffmpeg-static/ffmpeg");
test.use({ storageState: AUTH_FILE });

/** The two voices, each at its own pitch, so the recording can be checked for each one. */
const CANDIDATE_HZ = 300;
const INTERVIEWER_HZ = 1000;
/** A pitch neither voice has: what "no sound here" measures in this recording. */
const NOBODY_HZ = 2500;

test("R1 a recorded interview plays back beside its transcript", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "desktop only");
  test.setTimeout(240_000);
  const jobId = await createJob(page, "Recorded Frontend Engineer");
  await publishGuide(page);

  // No switch: the job's settings only say that interviews are recorded.
  await openDisclosure(page, "Job settings");
  await expect(page.getByText(/^Every AI interview is recorded/)).toBeVisible();
  await expect(page.getByText("Interviews are not being recorded")).toHaveCount(0);

  const who = person(info, "recorded");
  const link = await createInvite(page, jobId, who);

  // The candidate: Chrome's fake camera, and a microphone that "speaks" in short bursts at the candidate's pitch (bursts,
  // so the browser's noise suppression does not take it for steady noise). Granted without a prompt.
  const voice = path.join(info.outputDir, "candidate-voice.wav");
  const tone = path.join(info.outputDir, "interviewer-voice.wav");
  fs.mkdirSync(info.outputDir, { recursive: true });
  execFileSync(FFMPEG, ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${CANDIDATE_HZ}:sample_rate=48000`, "-af", "volume='if(lt(mod(t,1),0.6),1,0)':eval=frame", "-t", "180", "-ac", "1", voice]);
  execFileSync(FFMPEG, ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${INTERVIEWER_HZ}:sample_rate=24000`, "-t", "1.5", "-ac", "1", tone]);
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${voice}`, "--autoplay-policy=no-user-gesture-required"],
  });
  const base = info.project.use.baseURL!;
  const ctx = await browser.newContext({ baseURL: base, permissions: ["camera", "microphone"] });
  await ctx.addInitScript(fakeSpeechRecognition);
  // The candidate's own address, on requests to the app only: added to the upload to R2 it would make the browser ask R2
  // to allow that header too, which the bucket rightly refuses.
  await ctx.route(`${base}/**`, (r) => r.continue({ headers: { ...r.request().headers(), "x-forwarded-for": "10.9.9.9" } }));
  // The interviewer's voice: a tone for every sentence, in place of the speech service. Transcription is the fake
  // recogniser's; the server's is refused, so the microphone never reaches a speech service either. Registered after the
  // route above, so these answer first.
  const speech = fs.readFileSync(tone);
  await ctx.route(`${base}/api/tts`, (r) => r.fulfill({ status: 200, contentType: "audio/wav", body: speech }));
  await ctx.route(`${base}/api/stt`, (r) => r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"not in this test"}' }));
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

  // Answer two questions by speaking, then end the interview.
  for (let i = 0; i < 2; i++) {
    await cand.getByText("Your turn. Anna is listening.").waitFor({ timeout: 60_000 });
    await sendAnswer(cand, `Answer ${i + 1}: I would reproduce the problem first, then write a regression test, then fix it, and check it with the team.`);
  }
  await cand.getByText("Your turn. Anna is listening.").waitFor({ timeout: 60_000 });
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
  await expect(page.getByRole("heading", { name: "Recording", exact: true })).toBeVisible();
  const video = page.getByLabel("Interview recording");
  await expect(video).toBeVisible();
  // Two columns at this width: the transcript (open) on the left, the recording beside it on the right.
  const turn = (await page.locator("li[id^='turn-']").first().boundingBox())!;
  const player = (await video.boundingBox())!;
  expect(player.x).toBeGreaterThan(turn.x + turn.width);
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

  // The whole interview was stored as one MP4 beside the pieces when it ended, before anyone asked for it (disk store:
  // the folder can be read here).
  const candidateId = page.url().split("/").pop()!.split("?")[0]!;
  if (process.env.RECORDING_E2E !== "r2") {
    const folder = path.resolve(__dirname, "../data/qa-recordings/rec", candidateId);
    await expect.poll(() => (fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => /^interview-[0-9a-f]{16}\.mp4$/.test(f)) : []).length, { timeout: 60_000 }).toBe(1);
  }

  // The recruiter's download is that file: one picture and one sound track, with the camera, the candidate's voice (the
  // microphone) and the interviewer's voice (the server speech, which the recorder mixes in itself).
  const download = await page.request.get(`/api/candidates/${candidateId}/recording/download`);
  expect(download.status()).toBe(200);
  const file = path.join(info.outputDir, "recording.mp4");
  fs.writeFileSync(file, await download.body());
  const probe = spawnSync(FFMPEG, ["-hide_banner", "-i", file], { encoding: "utf8" }).stderr;
  fs.writeFileSync(path.join(info.outputDir, "recording-streams.txt"), probe);
  expect(probe.match(/Stream #0:\d+[^\n]*Video: h264/g) ?? []).toHaveLength(1);
  expect(probe.match(/Stream #0:\d+[^\n]*Audio: aac/g) ?? []).toHaveLength(1);
  const [, h, m, s] = /Duration: (\d+):(\d+):([\d.]+)/.exec(probe)!;
  expect(Number(h) * 3600 + Number(m) * 60 + Number(s)).toBeGreaterThan(10);
  const bandDb = (hz: number) => {
    const res = spawnSync(FFMPEG, ["-hide_banner", "-i", file, "-vn", "-af", `bandpass=f=${hz}:width_type=h:w=60,volumedetect`, "-f", "null", "-"], { encoding: "utf8" });
    return Number(/mean_volume: (-?[\d.]+) dB/.exec(res.stderr)?.[1] ?? "-91");
  };
  const levels = { candidate: bandDb(CANDIDATE_HZ), interviewer: bandDb(INTERVIEWER_HZ), nobody: bandDb(NOBODY_HZ) };
  fs.writeFileSync(path.join(info.outputDir, "recording-levels.json"), JSON.stringify(levels));
  expect(levels.candidate, JSON.stringify(levels)).toBeGreaterThan(levels.nobody + 15);
  expect(levels.interviewer, JSON.stringify(levels)).toBeGreaterThan(levels.nobody + 15);
});
