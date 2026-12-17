import fs from "node:fs";
import path from "node:path";
import { expect, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { fakeSpeechRecognition, say } from "../../e2e/fake-speech";

export const ART = path.join(process.cwd(), ".mission/prod-ready/artifacts", process.env.A11Y_OUT ?? "a11y");
fs.mkdirSync(ART, { recursive: true });

const EMAIL = "qa@example.com";
const PASSWORD = "mission-test-password-1";

export type Seed = { jobId: string; draftJobId?: string; invites: Record<string, { name: string; link: string }> };
const SEED_FILE = path.join(ART, "seed.json");
export const readSeed = (): Seed => JSON.parse(fs.readFileSync(SEED_FILE, "utf8"));
export const writeSeed = (s: Seed) => fs.writeFileSync(SEED_FILE, JSON.stringify(s, null, 2));

export const save = (name: string, data: unknown) => fs.writeFileSync(path.join(ART, name), typeof data === "string" ? data : JSON.stringify(data, null, 2));

/** Saves `notes` as the artifact `name`, keeping the keys an earlier run wrote that `notes` does not replace. */
export function mergeSave(name: string, notes: Record<string, unknown>) {
  const file = path.join(ART, name);
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  save(name, { ...old, ...notes });
}

/** Records every change inside a live region (aria-live, role=status/alert/log) so announcement volume can be counted. */
export const LIVE_LOG_SCRIPT = `
(() => {
  const SEL = '[aria-live]:not([aria-live=off]),[role=status],[role=alert],[role=log]';
  window.__live = [];
  const note = (el, type) => window.__live.push({ t: Math.round(performance.now()), region: el.getAttribute('role') || 'aria-live=' + el.getAttribute('aria-live'), text: (el.textContent || '').slice(0, 140), type });
  const start = () => new MutationObserver((muts) => {
    for (const m of muts) {
      const base = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      const reg = base && base.closest && base.closest(SEL);
      if (reg) note(reg, m.type);
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches && n.matches(SEL)) note(n, 'added');
        else if (n.querySelectorAll) n.querySelectorAll(SEL).forEach((r) => note(r, 'added-inside'));
      }
    }
  }).observe(document, { subtree: true, childList: true, characterData: true });
  start();
})();
`;

type LiveEvent = { t: number; region: string; text: string; type: string };
export const clearLive = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { __live: LiveEvent[] }).__live.length = 0;
  });
export const readLive = (page: Page) => page.evaluate(() => (window as unknown as { __live: LiveEvent[] }).__live);

const AUTH = path.join(ART, ".auth.json");
/** Signs in as the recruiter once, then reuses the saved session cookie while it is still valid. */
export async function login(page: Page) {
  if (fs.existsSync(AUTH)) {
    await page.context().addCookies(JSON.parse(fs.readFileSync(AUTH, "utf8")).cookies);
    await page.goto("/dashboard");
    if (!page.url().includes("/login")) return;
  }
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/dashboard**");
  await page.context().storageState({ path: AUTH });
}

export async function recruiterContext(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await login(page);
  return { context, page };
}

export const activeDescription = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return "BODY (focus lost)";
    return `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40)}"`;
  });

export async function createInvite(page: Page, jobId: string, name: string, email: string, timeFactor?: string) {
  await page.goto(`/dashboard/jobs/${jobId}`);
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await page.getByLabel("Candidate name").fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.locator("summary").filter({ hasText: /^Adjustments for / }).first().click();
  if (timeFactor) await page.getByLabel("Extra time").selectOption(timeFactor);
  await page.getByRole("button", { name: "Create link" }).click();
  const box = page.getByLabel(/^Interview link for /).first();
  await box.waitFor();
  return box.inputValue();
}

/** Creates an invite in a recruiter context that closes afterwards, and returns the interview link. */
export async function inviteLink(browser: Browser, jobId: string, name: string, email: string, timeFactor?: string) {
  const { context, page } = await recruiterContext(browser);
  const link = await createInvite(page, jobId, name, email, timeFactor);
  await context.close();
  return link;
}

export const ANSWER =
  "In my last role I led a small team through a difficult migration. I broke the work into stages, agreed clear owners, measured the results every week and adjusted when something slipped. The outcome was a calmer release and fewer incidents, and I would handle it the same way again.";

/**
 * A fresh browser context with camera and microphone permission, the live-region log, and e2e/fake-speech.ts in place of speech recognition.
 * `blockMic` makes getUserMedia fail as a denied permission does. `noSpeech` leaves the browser without speech recognition.
 */
export async function fresh(browser: Browser, opts: BrowserContextOptions & { blockMic?: boolean; noSpeech?: boolean } = {}) {
  const { blockMic, noSpeech, ...options } = opts;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ["camera", "microphone"], ...options });
  await context.addInitScript({ content: LIVE_LOG_SCRIPT });
  if (blockMic) await context.addInitScript({ content: "navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));" });
  if (noSpeech) await context.addInitScript({ content: "delete window.SpeechRecognition; delete window.webkitSpeechRecognition;" });
  else await context.addInitScript(fakeSpeechRecognition);
  return { context, page: await context.newPage() };
}

const turnOffSound = (page: Page) => page.getByRole("button", { name: "Sound off" }).click();

/** Lobby to room: consent, camera and microphone, join, then sound off. */
export async function joinVoice(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await page.getByRole("button", { name: "Join interview" }).click();
  await turnOffSound(page);
}

/** Reopens an interview that is already open, after a reload or in a second browser, then turns sound off. */
export async function rejoin(page: Page) {
  await page.getByRole("button", { name: "Rejoin interview" }).click();
  await turnOffSound(page);
}

/** Opens the invite link, gives consent and waits for the device step. */
export async function toDeviceStep(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.getByRole("heading", { name: /Check your camera/ }).waitFor();
}

export const waitForTurn = (page: Page) => page.getByText(/^Your turn/).first().waitFor({ timeout: 60_000 });

/** Speaks the answer and waits for the turn request the room sends after its end-of-speech pause. */
export async function sendAnswer(page: Page, text: string) {
  const turn = page.waitForResponse((r) => r.url().endsWith("/api/interview/turn") && r.request().method() === "POST");
  await say(page, text);
  await (await turn).finished();
}

/** Soft-asserts that the page has no answer box and no control that offers typing. */
export async function expectNoTypingUi(page: Page) {
  await expect.soft(page.locator("textarea")).toHaveCount(0);
  await expect.soft(page.getByRole("button", { name: /text-only|by typing|Type instead/i })).toHaveCount(0);
}

/** Speaks answers until the closing screen appears. Returns the number of answers given. */
export async function finishInterview(page: Page, max = 30) {
  let n = 0;
  for (; n < max; n++) {
    const state = await page
      .waitForFunction(() => {
        if (document.body.innerText.includes("What happens next")) return "closed";
        const st = [...document.querySelectorAll("[role=status]")].map((e) => e.textContent).join(" ");
        return /Your turn/.test(st) ? "turn" : false;
      }, null, { timeout: 60_000 })
      .then((h) => h.jsonValue());
    if (state === "closed") break;
    await sendAnswer(page, ANSWER);
  }
  return n;
}

/** Opens the first `details` disclosure whose summary contains `name`, unless it is already open. */
export async function openDisclosure(page: Page, name: string) {
  const summary = page.locator("details > summary").filter({ hasText: name }).first();
  const isOpen = await summary.evaluate((el) => (el.parentElement as HTMLDetailsElement).open);
  if (!isOpen) await summary.click();
}

/** Opens guide-editor round `n` (1-based), unless it is already open. */
export async function openRound(page: Page, n: number) {
  const round = page.locator(`li#round-${n}`);
  const open = await round.locator("details").first().evaluate((el) => (el as HTMLDetailsElement).open);
  if (!open) await round.locator("summary").first().click();
}
