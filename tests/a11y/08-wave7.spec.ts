import fs from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { activeDescription, ART, ariaSnap, axe, contrast, createInvite, expectNoTypingUi, fresh, joinVoice, login, openDisclosure, readSeed, save } from "./lib";

// Wave 7 confirm pass: N1, N6, N7, the F01 residue, the review note status and summary.
test.skip(process.env.A11Y_OUT !== "a11y-wave7", "wave-7 checks: run with A11Y_OUT=a11y-wave7");
test.describe.configure({ mode: "serial" });
const seed = readSeed();
const notes: Record<string, unknown> = {};
test.afterAll(() => {
  const file = `${ART}/note-wave7.json`;
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  save("note-wave7.json", { ...old, ...notes });
});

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
    // The invite form's box is the first checkbox on the page.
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
  };
  await axe(page, "w7-job-invite-link-created");
  await context.close();
});

test("device step: blocked microphone message, contact line, focus (F01 residue)", async ({ browser }) => {
  const { context: rc, page: rp } = await recruiter(browser);
  const link = await createInvite(rp, seed.jobId, "Wave7 Blocked Candidate", "w7blocked@example.com");
  await rc.close();
  const { context, page } = await fresh(browser, { blockMic: true });
  await toDevices(page, link);
  await clearLive(page);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  const live1 = await liveEvents(page);
  const msg = page.locator("[role=status][tabindex='-1']");
  const msgText = (await msg.innerText()).replace(/\s+/g, " ");
  const contactText = (await page.locator("section[aria-labelledby=cannot-speak]").innerText()).replace(/\s+/g, " ");
  notes.deviceBlocked = {
    focusAfterTurnOn: await activeDescription(page),
    statusRegionText: msgText.slice(0, 420),
    liveAfterTurnOn: live1,
    contactText,
    contactShown: /privacy@example\.com/.test(contactText),
  };
  await expectNoTypingUi(page);
  await axe(page, "w7-lobby-devices-blocked");
  await ariaSnap(page, "w7-lobby-devices-blocked");
  await contrast(page, "w7-lobby-devices-blocked");
  await context.close();
});

test("device step with working devices: focus goes to Join (F01 residue)", async ({ browser }) => {
  const { context: rc, page: rp } = await recruiter(browser);
  const link = await createInvite(rp, seed.jobId, "Wave7 Voice Candidate", "w7voice@example.com");
  await rc.close();
  const { context, page } = await fresh(browser);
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
  const link = await createInvite(rp, seed.jobId, "Wave7 Room Candidate", "w7room@example.com");
  await rc.close();
  const { context, page } = await fresh(browser);
  await joinVoice(page, link);
  await page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });
  const cap = await page.locator("[aria-label='Caption text']").first().evaluate((e) => ({ tag: e.tagName, role: e.getAttribute("role"), tabindex: e.getAttribute("tabindex") }));
  await axe(page, "w7-room-listening");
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
