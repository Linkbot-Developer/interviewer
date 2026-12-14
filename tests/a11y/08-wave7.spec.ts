import fs from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { activeDescription, ART, ariaSnap, axe, contrast, createInvite, LIVE_LOG_SCRIPT, login, openDisclosure, readSeed, save } from "./lib";

// Wave 7 confirm pass: N1, N6, N7, the F01 residue, the device-step adjustment request, the review note status and summary.
test.skip(process.env.A11Y_OUT !== "a11y-wave7", "wave-7 checks: run with A11Y_OUT=a11y-wave7");
test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } });
test.describe.configure({ mode: "serial" });
const seed = readSeed();
const notes: Record<string, unknown> = {};
test.afterAll(() => {
  const file = `${ART}/note-wave7.json`;
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  save("note-wave7.json", { ...old, ...notes });
});

async function cand(browser: Browser, opts: { deny?: boolean; fake?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: opts.fake ? ["camera", "microphone"] : [] });
  await context.addInitScript({ content: LIVE_LOG_SCRIPT });
  if (opts.deny) await context.addInitScript({ content: "navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));" });
  return { context, page: await context.newPage() };
}
async function recruiter(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await login(page);
  return { context, page };
}
async function toDevices(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.getByRole("heading", { name: /Check your camera/ }).waitFor();
}
const liveEvents = (page: Page) => page.evaluate(() => (window as unknown as { __live: { region: string; text: string }[] }).__live.map((e) => `${e.region}: ${e.text.slice(0, 110)}`));
const clearLive = (page: Page) => page.evaluate(() => ((window as unknown as { __live: unknown[] }).__live.length = 0));

test("invite form: checkbox order, Create link aria-disabled and focus on the new link (N6, N7)", async ({ browser }) => {
  const { context, page } = await recruiter(browser);
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  const order = await page.evaluate(() => {
    // The checkbox has no name now (one hidden input carries allowText on the Adjust form only); the invite row's box is the first checkbox on the page.
    const cb = document.querySelector("input[type=checkbox]")!;
    const btn = [...document.querySelectorAll("button")].find((b) => /Create link/.test(b.textContent ?? ""))!;
    return { checkboxBeforeButton: !!(cb.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING) };
  });
  await page.getByLabel("Candidate name").fill("Wave7 Invite Probe");
  await page.getByLabel("Email", { exact: true }).fill("w7probe@example.com");
  const btn = page.getByRole("button", { name: /Create link|Creating/ });
  await btn.focus();
  await page.keyboard.press("Enter");
  await page.getByLabel(/^Interview link for /).first().waitFor();
  await page.waitForTimeout(400);
  notes.inviteForm = {
    ...order,
    focusAfterCreate: await activeDescription(page),
    buttonAfter: { text: await btn.textContent(), ariaDisabled: await btn.getAttribute("aria-disabled"), disabledAttr: await btn.getAttribute("disabled") },
    // The form resets to one row with its Adjustments disclosure closed, so the box is hidden: query it by role, including hidden, because row buttons also say "Allow typed answers".
    checkboxDefaultChecked: await page.getByRole("checkbox", { name: "Allow typed answers", includeHidden: true }).first().isChecked(),
  };
  await axe(page, "w7-job-invite-link-created");
  await context.close();
});

test("device step: blocked microphone message, contact line, Ask to answer by typing, focus (F01 residue)", async ({ browser }) => {
  const { context: rc, page: rp } = await recruiter(browser);
  const link = await createInvite(rp, seed.jobId, "Wave7 Adjust Candidate", "w7adjust@example.com", undefined, false);
  await rc.close();
  const { context, page } = await cand(browser, { deny: true });
  await toDevices(page, link);
  await clearLive(page);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  const live1 = await liveEvents(page);
  const msg = page.locator("[role=status][tabindex='-1']");
  const msgText = (await msg.innerText()).replace(/\s+/g, " ");
  notes.deviceBlocked = {
    focusAfterTurnOn: await activeDescription(page),
    statusRegionText: msgText.slice(0, 420),
    liveAfterTurnOn: live1,
    contactShown: /privacy@example\.com/.test(msgText),
    askButton: await page.getByRole("button", { name: "Ask to answer by typing" }).count(),
    textOnlyButton: await page.getByRole("button", { name: "Join in text-only mode" }).count(),
  };
  await axe(page, "w7-lobby-devices-blocked-ask");
  await ariaSnap(page, "w7-lobby-devices-blocked-ask");
  await contrast(page, "w7-lobby-devices-blocked-ask");
  await clearLive(page);
  const ask = page.getByRole("button", { name: "Ask to answer by typing" });
  await ask.focus();
  await page.keyboard.press("Enter");
  await page.getByText(/Request sent/).waitFor();
  await page.waitForTimeout(500);
  notes.askRequest = { focusAfterAsk: await activeDescription(page), liveAfterAsk: await liveEvents(page), askButtonGone: (await ask.count()) === 0 };
  await axe(page, "w7-lobby-devices-asked");
  await context.close();

  // The recruiter sees the request and allows typing on the row.
  const r = await recruiter(browser);
  await r.page.goto(`/dashboard/jobs/${seed.jobId}`);
  const row = () => r.page.locator("tr", { hasText: "Wave7 Adjust Candidate" });
  notes.recruiterRow = { askedBadge: await row().getByText("Asked to answer by typing").count(), buttonName: await row().getByRole("button", { name: /Allow typed answers/ }).textContent() };
  await axe(r.page, "w7-job-published-adjustment-row");
  await row().getByRole("button", { name: /Allow typed answers/ }).click();
  await row().getByRole("button", { name: /Typed answers/ }).waitFor();
  notes.recruiterRowAfter = { buttonName: await row().getByRole("button", { name: /Typed answers/ }).textContent(), focusAfter: await activeDescription(r.page) };
  await r.context.close();

  // The same link now offers text mode, even with the microphone still blocked.
  const c2 = await cand(browser, { deny: true });
  await toDevices(c2.page, link);
  await c2.page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await c2.page.waitForTimeout(1200);
  const after: Record<string, unknown> = { textOnlyButton: await c2.page.getByRole("button", { name: "Join in text-only mode" }).count(), askButton: await c2.page.getByRole("button", { name: "Ask to answer by typing" }).count() };
  await axe(c2.page, "w7-lobby-devices-blocked-text-allowed");
  await c2.page.getByRole("button", { name: "Join in text-only mode" }).click();
  await c2.page.locator("#answer").waitFor();
  await c2.page.locator("#answer").click();
  await c2.page.keyboard.type("Typed after the adjustment", { delay: 20 });
  after.typed = await c2.page.locator("#answer").inputValue();
  after.focus = await activeDescription(c2.page);
  notes.afterAllowed = after;
  await c2.context.close();
});

test("device step with working devices: focus goes to Join (F01 residue)", async ({ browser }) => {
  const { context: rc, page: rp } = await recruiter(browser);
  const link = await createInvite(rp, seed.jobId, "Wave7 Voice Candidate", "w7voice@example.com", undefined, false);
  await rc.close();
  const { context, page } = await cand(browser, { fake: true });
  await toDevices(page, link);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Working").first()).toBeVisible();
  const at = [] as string[];
  for (const ms of [100, 600, 1500]) { await page.waitForTimeout(ms); at.push(await activeDescription(page)); }
  notes.deviceOk = { focusAfterTurnOn: at[at.length - 1], focusOverTime: at, joinEnabledNow: await page.getByRole("button", { name: "Join interview" }).isEnabled() };
  await axe(page, "w7-lobby-devices-ok");
  await context.close();
});

test("room: Keep going returns focus to End; caption box role (F01 residue, N1)", async ({ browser }) => {
  const { context: rc, page: rp } = await recruiter(browser);
  const link = await createInvite(rp, seed.jobId, "Wave7 Room Candidate", "w7room@example.com", undefined, true);
  await rc.close();
  const { context, page } = await cand(browser);
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.getByRole("button", { name: "Join in text-only mode" }).click();
  await page.locator("#answer").waitFor();
  await page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });
  const cap = await page.locator("[aria-label='Caption text']").first().evaluate((e) => ({ tag: e.tagName, role: e.getAttribute("role"), tabindex: e.getAttribute("tabindex") }));
  await axe(page, "w7-room-text-listening");
  await page.getByRole("button", { name: "End", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Keep going" }).waitFor();
  const focusOnConfirm = await activeDescription(page);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  notes.room = { caption: cap, focusOnConfirm, focusAfterKeepGoing: await activeDescription(page) };
  await context.close();
});

test("review page: note saved status and session summary", async ({ browser }) => {
  const { context, page } = await recruiter(browser);
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  // A completed interview, so the session summary has data to show.
  const href = await page.locator('a[href*="/dashboard/candidates/"]', { hasText: /^Review$/ }).first().getAttribute("href");
  await page.goto(href!);
  await openDisclosure(page, "Notes"); // closed disclosure since Wave 5
  const note = page.locator("textarea").first();
  await note.click();
  await page.keyboard.type("Wave seven note", { delay: 20 });
  const saveBtn = page.getByRole("button", { name: "Save note" });
  await saveBtn.focus();
  await page.keyboard.press("Enter");
  await page.getByText(/Note saved at/).first().waitFor();
  await page.waitForTimeout(500);
  const statusEl = page.getByText(/Note saved at/).first();
  notes.noteSaved = {
    text: await statusEl.textContent(),
    role: await statusEl.evaluate((e) => e.getAttribute("role") ?? e.closest("[role]")?.getAttribute("role") ?? null),
    focus: await activeDescription(page),
    noteKept: await page.locator("textarea").first().inputValue(),
  };
  const summaryHeading = page.getByRole("heading", { name: /Session summary/ });
  notes.sessionSummary = {
    present: await summaryHeading.count(),
    text: ((await summaryHeading.locator("xpath=..").innerText().catch(() => "")) ?? "").replace(/\s+/g, " ").slice(0, 600),
    headingOrder: await page.locator("h1,h2,h3").allInnerTexts(),
  };
  await axe(page, "w7-review-note-saved");
  await ariaSnap(page, "w7-review-note-saved");
  await contrast(page, "w7-review-note-saved");
  await context.close();
});
