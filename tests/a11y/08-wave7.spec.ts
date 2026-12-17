import { expect, test } from "@playwright/test";
import { ariaSnap, axe, contrast } from "./audit";
import { activeDescription, clearLive, expectNoTypingUi, fresh, inviteLink, joinVoice, mergeSave, openDisclosure, readLive, readSeed, recruiterContext, toDeviceStep, waitForTurn } from "./lib";

test.skip(process.env.A11Y_OUT !== "a11y-wave7", "wave-7 checks: run with A11Y_OUT=a11y-wave7");
test.describe.configure({ mode: "serial" });
const seed = readSeed();
const notes: Record<string, unknown> = {};
test.afterAll(() => mergeSave("note-wave7.json", notes));

test("invite form: checkbox order, Create link aria-disabled and focus on the new link (N6, N7)", async ({ browser }) => {
  const { context, page } = await recruiterContext(browser);
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  const order = await page.evaluate(() => {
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
  const link = await inviteLink(browser, seed.jobId, "Wave7 Blocked Candidate", "w7blocked@example.com");
  const { context, page } = await fresh(browser, { blockMic: true });
  await toDeviceStep(page, link);
  await clearLive(page);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  const live1 = (await readLive(page)).map((e) => `${e.region}: ${e.text.slice(0, 110)}`);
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
  const link = await inviteLink(browser, seed.jobId, "Wave7 Voice Candidate", "w7voice@example.com");
  const { context, page } = await fresh(browser);
  await toDeviceStep(page, link);
  await page.getByRole("button", { name: "Turn on camera and microphone" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Working").first()).toBeVisible();
  const at: string[] = [];
  for (const ms of [100, 600, 1500]) {
    await page.waitForTimeout(ms);
    at.push(await activeDescription(page));
  }
  notes.deviceOk = { focusAfterTurnOn: at[at.length - 1], focusOverTime: at, joinEnabledNow: await page.getByRole("button", { name: "Join interview" }).isEnabled() };
  await axe(page, "w7-lobby-devices-ok");
  await context.close();
});

test("room: Keep going returns focus to End; caption box role (F01 residue, N1)", async ({ browser }) => {
  const link = await inviteLink(browser, seed.jobId, "Wave7 Room Candidate", "w7room@example.com");
  const { context, page } = await fresh(browser);
  await joinVoice(page, link);
  await waitForTurn(page);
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
  const { context, page } = await recruiterContext(browser);
  await page.goto(`/dashboard/jobs/${seed.jobId}`);
  const href = await page.locator('a[href*="/dashboard/candidates/"]', { hasText: /^Review$/ }).first().getAttribute("href");
  await page.goto(href!);
  await openDisclosure(page, "Notes");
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
    noteKept: await note.inputValue(),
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
