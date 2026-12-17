import fs from "node:fs";
import path from "node:path";
import { test as base, expect, type BrowserContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { fakeSpeechRecognition, say } from "./fake-speech";

// ---------------------------------------------------------------------------------------------
// Test data. Credentials are the test-only ones from the mission brief.
// ---------------------------------------------------------------------------------------------

export const STATE_DIR = path.join(__dirname, ".state");
export const AUTH_FILE = path.join(STATE_DIR, "recruiter.json");
export const EMAIL = "qa@example.com";
export const PASSWORD = "mission-test-password-1";
export const JOB_TITLE = "Senior Frontend Engineer";
export const REPORT_HEADER = "Decision support for a human reviewer, not a hiring decision.";

/** The remote sentence is the one the interviewer must quote. The text never mentions pay. */
export const REMOTE_SENTENCE = "This is a fully remote role with occasional team meetups in Singapore.";
export const JOB_DESCRIPTION = [
  "We are hiring a Senior Frontend Engineer to build our customer-facing web app.",
  "You will work with React and TypeScript every day, care about accessibility and performance, and mentor two junior engineers.",
  REMOTE_SENTENCE,
  "The team ships weekly and values testing and clear written communication.",
  "You will partner closely with design and product.",
].join(" ");

export const EDITED_QUESTION = "QA edit: what is the most important lesson you have learned about shipping frontend code safely?";

/** Long enough (25+ words, no figures) that the scripted interviewer moves on without a follow-up. */
const FILLER =
  "I worked closely with designers and product managers, wrote the plan down before building, agreed the trade-offs with the team, and checked the result with real users afterwards so that we could learn from it.";
export const ANSWERS = [
  `I am a frontend engineer and I led the migration of our component library, which taught me to plan carefully. ${FILLER}`,
  `One example is a disagreement about state management where I wrote a short proposal and we ran a small experiment together. ${FILLER}`,
  `A project that slipped taught me to cut scope early and to tell stakeholders the truth quickly. ${FILLER}`,
  `I used React and TypeScript to build a design system with strict types and automated accessibility checks. ${FILLER}`,
  `I debug by reproducing the problem first, then bisecting the change history, then writing a regression test. ${FILLER}`,
  `In week one I would meet the stakeholder, list what is blocking the project, and agree a realistic plan with the team. ${FILLER}`,
];

const projectKey = (info: TestInfo) => info.project.name;

// ---------------------------------------------------------------------------------------------
// World: ids created by earlier journeys, cached on disk so a worker restart does not lose them.
// global-setup.ts wipes e2e/.state at the start of every run.
// ---------------------------------------------------------------------------------------------

export type Invitee = { candidateId?: string; name: string; email: string; link: string };
export type World = { jobId?: string; completed?: Invitee };

const worldFile = (info: TestInfo) => path.join(STATE_DIR, `world-${projectKey(info)}.json`);
export const readWorld = (info: TestInfo): World => {
  try {
    return JSON.parse(fs.readFileSync(worldFile(info), "utf8")) as World;
  } catch {
    return {};
  }
};
export const writeWorld = (info: TestInfo, patch: World) => {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(worldFile(info), JSON.stringify({ ...readWorld(info), ...patch }, null, 2));
};

let nameCounter = 0;
/** Unique, readable identity per call so tests never collide on names or emails. */
export const person = (info: TestInfo, label: string) => {
  nameCounter += 1;
  const tag = `${projectKey(info)}${nameCounter}${Date.now().toString(36).slice(-4)}`;
  return { name: `Priya ${label[0]!.toUpperCase()}${label.slice(1)}${nameCounter}`, email: `priya.${label}.${tag}@example.com` };
};

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const randomIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

type Fixtures = {
  /** Opens a new anonymous browser context (no recruiter cookie) with the project's viewport, a granted fake camera and microphone, and fake speech recognition. */
  anon: () => Promise<BrowserContext>;
  pageErrors: string[];
};

export const test = base.extend<Fixtures>({
  pageErrors: [
    async ({ context }, use) => {
      const errors: string[] = [];
      const watch = (p: Page) => p.on("pageerror", (e) => errors.push(`${p.url()}: ${e.message}`));
      context.pages().forEach(watch);
      context.on("page", watch);
      await use(errors);
      expect(errors, "uncaught JavaScript errors in the page").toEqual([]);
    },
    { auto: true },
  ],
  anon: async ({ browser, pageErrors }, use, testInfo) => {
    const made: BrowserContext[] = [];
    await use(async () => {
      const { viewport, isMobile, hasTouch, baseURL } = testInfo.project.use;
      // The login limiter counts per x-forwarded-for value, so each context gets its own.
      // newContext inherits test.use({ storageState }), so anonymous means an explicitly empty state.
      const ctx = await browser.newContext({ viewport, isMobile, hasTouch, baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { "x-forwarded-for": randomIp() }, permissions: ["camera", "microphone"] });
      await ctx.addInitScript(fakeSpeechRecognition);
      const watch = (p: Page) => p.on("pageerror", (e) => pageErrors.push(`${p.url()}: ${e.message}`));
      ctx.on("page", watch);
      made.push(ctx);
      return ctx;
    });
    for (const c of made) await c.close().catch(() => {});
  },
});
export { expect };

// ---------------------------------------------------------------------------------------------
// Recruiter helpers
// ---------------------------------------------------------------------------------------------

export async function login(page: Page, password = PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

export async function createJob(page: Page, title = JOB_TITLE): Promise<string> {
  await page.goto("/dashboard/jobs/new");
  await page.getByLabel("Job title").fill(title);
  await page.getByLabel("Job description").fill(JOB_DESCRIPTION);
  await page.getByRole("button", { name: "Generate interview guide" }).click();
  // "/dashboard/jobs/new" also matches a naive pattern, so exclude it.
  await page.waitForURL((u) => /^\/dashboard\/jobs\/(?!new$)[^/]+$/.test(u.pathname));
  return page.url().split("/").pop()!;
}

export async function publishGuide(page: Page) {
  await page.getByRole("button", { name: "Publish guide" }).click();
  // w5: the invite panel moved into a dialog behind one "Invite" button, so a published job shows that button.
  await expect(page.getByRole("button", { name: "Invite", exact: true })).toBeVisible();
}

/** Creates and publishes a job through the UI, once per project, and remembers it. */
export async function ensureJob(page: Page, info: TestInfo): Promise<string> {
  const known = readWorld(info).jobId;
  if (known) return known;
  const id = await createJob(page);
  await publishGuide(page);
  writeWorld(info, { jobId: id });
  return id;
}

/** Creates a link. Interviews are voice only, so the suite answers by speaking (see joinVoice and sendAnswer). */
export async function createInvite(page: Page, jobId: string, who: { name: string; email: string }): Promise<string> {
  await page.goto(`/dashboard/jobs/${jobId}`);
  // w5: the invite panel is a modal dialog opened by the one "Invite" button.
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  // The labels read "Candidate name (required)" and "Email (required)" since the redesign.
  await page.getByLabel(/^Candidate name/).first().fill(who.name);
  await page.getByLabel(/^Email/).first().fill(who.email);
  await page.getByRole("button", { name: "Create link" }).click();
  const box = page.getByLabel(/^Interview link for /).first();
  await expect(box).toBeVisible();
  return box.inputValue();
}

export async function candidateIdFor(page: Page, jobId: string, email: string): Promise<string> {
  await page.goto(`/dashboard/jobs/${jobId}`);
  const row = page.getByRole("listitem").filter({ hasText: email });
  const href = await row.getByRole("link", { name: /Review|View/ }).getAttribute("href");
  return href!.split("/").pop()!;
}

// ---------------------------------------------------------------------------------------------
// Candidate helpers
// ---------------------------------------------------------------------------------------------

const READY = (page: Page) => page.getByText("Your turn. Anna is listening.");
const CLOSED = (page: Page) => page.getByRole("heading", { name: /^Thank you, / });
export const captionOf = (page: Page): Locator => page.getByLabel("Live captions").locator("p[aria-live]");

/**
 * The candidate turns the sound off, so each question shows as a caption at once instead of waiting for a headless
 * browser's speech, which has no voice to play.
 */
export async function soundOff(page: Page) {
  const sound = page.getByRole("button", { name: "Sound off" });
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
}

/** Lobby: tick consent, turn on the fake camera and microphone, join, sound off. Ends in the meeting room. */
export async function joinVoice(page: Page, link: string) {
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to device check" }).click();
  await page.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await page.getByRole("button", { name: "Join interview" }).click();
  await soundOff(page);
}

/** After a reload, or a second tab, the open interview needs a click to reopen the microphone. Ends in the meeting room, sound off. */
export async function rejoin(page: Page) {
  await page.getByRole("button", { name: "Rejoin interview" }).click();
  await soundOff(page);
}

/** Waits until it is the candidate's turn or the interview has closed. Returns true while open. */
export async function waitForTurn(page: Page): Promise<boolean> {
  await READY(page).or(CLOSED(page)).waitFor({ timeout: 30_000 });
  return !(await CLOSED(page).isVisible());
}

/** Speaks the answer. The room sends it after the end-of-speech pause (2.5 seconds), with nothing to press. */
export async function sendAnswer(page: Page, text: string) {
  const turn = page.waitForResponse((r) => r.url().endsWith("/api/interview/turn") && r.request().method() === "POST");
  await say(page, text);
  const res = await turn;
  await res.finished();
}

export type InterviewLog = {
  rounds: Set<string>;
  asked: string[];
  remoteReply?: string;
  salaryReply?: string;
  answers: number;
  closed: boolean;
};

/**
 * Speaks answers until the interview closes. When the interviewer opens the candidate-questions
 * round, asks about remote work and then about salary, then says there is nothing more.
 */
export async function runInterview(page: Page, opts: { askRole?: boolean; maxAnswers?: number; stopAfter?: number } = {}): Promise<InterviewLog> {
  const log: InterviewLog = { rounds: new Set(), asked: [], answers: 0, closed: false };
  let stage = 0;
  for (let i = 0; i < (opts.maxAnswers ?? 60); i++) {
    if (!(await waitForTurn(page))) {
      log.closed = true;
      break;
    }
    if (opts.stopAfter !== undefined && log.answers >= opts.stopAfter) break;
    const part = await page.getByText(/^Part \d+ of \d+/).first().innerText();
    if (part) log.rounds.add(part);
    const question = (await captionOf(page).innerText()).replace(/^Anna:\s*/, "");
    log.asked.push(question);
    let text = ANSWERS[log.answers % ANSWERS.length]!;
    // A marker that appears in exactly one candidate turn, for the transcript-search journey.
    if (log.answers === 1) text = `On the ORCHID programme: ${text}`;
    if (opts.askRole !== false) {
      if (stage === 0 && /what would you like to know about the role/i.test(question)) {
        text = "Is the role remote?";
        stage = 1;
      } else if (stage === 1) {
        log.remoteReply = question;
        text = "What is the salary for this role?";
        stage = 2;
      } else if (stage === 2) {
        log.salaryReply = question;
        text = "No, that's all, thank you.";
        stage = 3;
      }
    }
    await sendAnswer(page, text);
    log.answers += 1;
  }
  if (!log.closed && opts.stopAfter === undefined) log.closed = await CLOSED(page).isVisible();
  return log;
}

/** Runs a whole interview in a fresh anonymous context and returns the invitee. */
export async function completeInterview(page: Page, anon: () => Promise<BrowserContext>, jobId: string, who: { name: string; email: string }, opts: { askRole?: boolean } = {}) {
  const link = await createInvite(page, jobId, who);
  const ctx = await anon();
  const cand = await ctx.newPage();
  await joinVoice(cand, link);
  const log = await runInterview(cand, opts);
  return { link, log, page: cand, invitee: { ...who, link } as Invitee };
}

/** Candidate has completed an interview in this project (created lazily by the first user). */
export async function ensureCompleted(page: Page, anon: () => Promise<BrowserContext>, info: TestInfo): Promise<Invitee & { jobId: string; candidateId: string }> {
  const jobId = await ensureJob(page, info);
  const known = readWorld(info).completed;
  if (known?.candidateId) return { ...known, jobId, candidateId: known.candidateId };
  const { invitee, page: cand } = await completeInterview(page, anon, jobId, person(info, "complete"));
  await cand.close();
  const candidateId = await candidateIdFor(page, jobId, invitee.email);
  writeWorld(info, { completed: { ...invitee, candidateId } });
  return { ...invitee, jobId, candidateId };
}

/** True when the page scrolls sideways. */
export async function overflowsHorizontally(page: Page): Promise<{ over: number; widest?: string }> {
  return page.evaluate(() => {
    const el = document.documentElement;
    const over = Math.max(el.scrollWidth, document.body.scrollWidth) - el.clientWidth;
    let widest: string | undefined;
    if (over > 0) {
      // Elements inside a scroll container (overflow-x auto/scroll/hidden/clip) cannot widen the page.
      // A scroll container clips a descendant, except that an absolutely positioned element is only
      // clipped by a container that is its containing block (nearest positioned ancestor) or above it.
      const clipped = (node: Element) => {
        const abs = getComputedStyle(node).position === "absolute";
        let reachedBlock = !abs;
        for (let p = node.parentElement; p && p !== document.body && p !== el; p = p.parentElement) {
          const cs = getComputedStyle(p);
          if (abs && !reachedBlock && cs.position !== "static") reachedBlock = true;
          if (reachedBlock && cs.overflowX !== "visible") return true;
        }
        return false;
      };
      let max = 0;
      for (const node of Array.from(document.body.querySelectorAll("*"))) {
        if (clipped(node)) continue;
        const r = node.getBoundingClientRect();
        if (r.right > max) {
          max = r.right;
          widest = `${node.tagName.toLowerCase()}${node.id ? "#" + node.id : ""}${typeof node.className === "string" && node.className ? "." + node.className.split(" ").slice(0, 3).join(".") : ""} right=${Math.round(r.right)}`;
        }
      }
    }
    return { over, widest };
  });
}

/**
 * Notes, Details, Activity and Data and deletion on the review page are closed disclosures (Wave 5):
 * a control inside one cannot be clicked or focused until it is opened. Opens it once; safe to call again.
 */
export async function openDisclosure(page: Page, name: string) {
  const summary = page.locator("details > summary").filter({ hasText: name }).first();
  const isOpen = await summary.evaluate((el) => (el.parentElement as HTMLDetailsElement).open);
  if (!isOpen) await summary.click();
}

/**
 * w5: the guide editor opens one round at a time (opening one closes the others). Opens round `n` (1-based); safe to call again.
 */
export async function openRound(page: Page, n: number) {
  const round = page.locator(`li#round-${n}`);
  const open = await round.locator("details").first().evaluate((el) => (el as HTMLDetailsElement).open);
  if (!open) await round.locator("summary").first().click();
}

/**
 * w5: competencies, weights and follow-ups sit in each round's "Scoring" disclosure. Opens the first round that still
 * scores a competency, then its Scoring section; returns false when no round does.
 */
export async function openScoredRound(page: Page): Promise<boolean> {
  const round = page.locator("li[id^='round-']").filter({ hasText: /[1-9]\d* competenc/ }).first();
  if ((await round.count()) === 0) return false;
  const outer = round.locator("details").first();
  if (!(await outer.evaluate((el) => (el as HTMLDetailsElement).open))) await round.locator("summary").first().click();
  const scoring = round.locator("details > summary").filter({ hasText: /^Scoring/ }).first();
  if (!(await scoring.evaluate((el) => (el.parentElement as HTMLDetailsElement).open))) await scoring.click();
  return true;
}
