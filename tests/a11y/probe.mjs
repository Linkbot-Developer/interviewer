// One-off diagnostics used while auditing (not part of the suite). Run: node tests/a11y/probe.mjs
import { chromium } from "@playwright/test";
import fs from "node:fs";
import { fakeSpeechRecognition } from "../../e2e/fake-speech.ts";

const seed = JSON.parse(fs.readFileSync(`.mission/prod-ready/artifacts/${process.env.A11Y_OUT ?? "a11y"}/seed.json`, "utf8"));
const base = "http://localhost:3313";
// The candidate room is voice only: fake camera and microphone here, fake speech recognition on the candidate context below.
const browser = await chromium.launch({ channel: "chrome", args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
await page.goto(`${base}/login`);
await page.getByLabel("Email").fill("qa@example.com");
await page.getByLabel("Password").fill("mission-test-password-1");
await page.getByRole("button", { name: "Sign in" }).click();
await page.waitForURL("**/dashboard**");

// 1. accent save
await page.goto(`${base}/dashboard/settings`);
const before = await page.getByLabel("Accent colour", { exact: true }).inputValue();
await page.getByLabel("Accent colour", { exact: true }).fill("#ffd400");
await page.getByRole("button", { name: "Save settings" }).click();
await page.waitForTimeout(1500);
console.log("accent field before:", before);
console.log("status text after save:", await page.locator("form [role=status]").allTextContents());
await page.reload();
console.log("accent field after reload:", await page.getByLabel("Accent colour", { exact: true }).inputValue());
console.log("--accent on dashboard wrapper:", await page.evaluate(() => document.querySelector("div[style*='--accent']")?.getAttribute("style")));

// 2. job page overflow at 320
await page.setViewportSize({ width: 320, height: 256 });
await page.goto(`${base}/dashboard/jobs/${seed.jobId}`);
await page.waitForLoadState("networkidle");
const worst = await page.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const sel = (e) => e.tagName.toLowerCase() + "." + String(e.className).split(" ").slice(0, 4).join(".");
  return [...document.querySelectorAll("body *")]
    .map((e) => ({ e, r: e.getBoundingClientRect() }))
    .filter(({ r }) => r.right > vw + 1)
    .sort((a, b) => b.r.right - a.r.right)
    .slice(0, 6)
    .map(({ e, r }) => `${sel(e)} right=${Math.round(r.right)} parent=${sel(e.parentElement)} parentOverflowX=${getComputedStyle(e.parentElement).overflowX}`);
});
console.log("job page widest elements at 320:", worst);

// 3. room at 320: does Tab reach the caption scroller?
await page.setViewportSize({ width: 1280, height: 800 });
await page.goto(`${base}/dashboard/jobs/${seed.jobId}`);
await page.getByLabel("Candidate name").fill("Candidate Probe");
await page.getByLabel("Email", { exact: true }).fill("probe@example.com");
await page.getByRole("button", { name: "Create link" }).click();
const probeLink = await page.getByLabel(/^Interview link for /).first().inputValue();
const c2 = await browser.newContext({ viewport: { width: 320, height: 256 }, permissions: ["camera", "microphone"] });
await c2.addInitScript(fakeSpeechRecognition);
const rp = await c2.newPage();
await rp.goto(probeLink);
await rp.getByRole("checkbox").check();
await rp.getByRole("button", { name: "Continue to device check" }).click();
await rp.getByRole("button", { name: "Turn on camera and microphone" }).click();
await rp.getByRole("button", { name: "Join interview" }).click();
await rp.getByText(/^Your turn/).first().waitFor();
const stops = [];
for (let i = 0; i < 8; i++) {
  await rp.keyboard.press("Tab");
  stops.push(await rp.evaluate(() => {
    const e = document.activeElement;
    return e === document.body ? "BODY" : `${e.tagName.toLowerCase()}${e.hasAttribute("aria-live") ? "[aria-live caption]" : ""} "${(e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 25)}"`;
  }));
}
console.log("Tab stops in room @320:", stops);
const cap = await rp.evaluate(() => { const p = document.querySelector("p[aria-live]"); return [p.clientHeight, p.scrollHeight]; });
console.log("caption client/scroll height:", cap);
await browser.close();
