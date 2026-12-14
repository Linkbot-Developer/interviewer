import type { BrowserContext, Page } from "@playwright/test";
import {
  ANSWERS,
  AUTH_FILE,
  JOB_TITLE,
  openDisclosure,
  openRound,
  openScoredRound,
  candidateIdFor,
  captionOf,
  createInvite,
  createJob,
  ensureCompleted,
  ensureJob,
  expect,
  joinText,
  login,
  overflowsHorizontally,
  person,
  publishGuide,
  sendAnswer,
  test,
  waitForTurn,
} from "./support";

// Exploratory charters turned into repeatable checks. Each test asserts the behaviour a careful
// product should have; a red test here is a finding listed in .mission/prod-ready/artifacts/qa-bugs.md.
test.use({ storageState: AUTH_FILE });

type Turn = { seq: number; role: "interviewer" | "candidate"; text: string };
const turnsOf = async (ctx: BrowserContext): Promise<Turn[]> => ((await (await ctx.request.get("/api/interview/state")).json()) as { turns: Turn[] }).turns;
const alternates = (turns: Turn[]) => turns.every((t, i) => t.role === (i % 2 === 0 ? "interviewer" : "candidate"));
const rawTurn = (ctx: BrowserContext, text: string) => ctx.request.post("/api/interview/turn", { data: { kind: "answer", text, source: "text" } });

async function startedCandidate(page: Page, anon: () => Promise<BrowserContext>, info: Parameters<typeof person>[0], label: string) {
  const jobId = await ensureJob(page, info);
  const who = person(info, label);
  const link = await createInvite(page, jobId, who);
  const ctx = await anon();
  const cand = await ctx.newPage();
  await joinText(cand, link);
  await waitForTurn(cand);
  return { jobId, who, link, ctx, cand };
}

// ---------------------------------------------------------------------------------------------
test.describe("charter: double click and double submit", () => {
  test("E1a two answers sent at the same instant never break the transcript order", async ({ page, anon }, info) => {
    const { ctx } = await startedCandidate(page, anon, info, "race");
    const [a, b] = await Promise.all([rawTurn(ctx, ANSWERS[0]!), rawTurn(ctx, ANSWERS[0]! + " second")]);
    await Promise.all([a.text(), b.text()]);
    info.annotations.push({ type: "evidence", description: `concurrent answers returned ${a.status()} and ${b.status()}` });
    expect([a.status(), b.status()].every((s) => s === 200 || s === 409), `statuses ${a.status()}/${b.status()}`).toBe(true);
    const turns = await turnsOf(ctx);
    expect(alternates(turns), JSON.stringify(turns.map((t) => `${t.seq}:${t.role}`))).toBe(true);
  });

  test("E1b double-clicking Send records the answer once", async ({ page, anon }, info) => {
    const { ctx, cand } = await startedCandidate(page, anon, info, "dblsend");
    await cand.locator("#answer").fill(ANSWERS[0]!);
    await cand.getByRole("button", { name: "Send" }).dblclick();
    await waitForTurn(cand);
    const turns = await turnsOf(ctx);
    expect(turns.filter((t) => t.role === "candidate")).toHaveLength(1);
    expect(alternates(turns)).toBe(true);
  });

  test("E1c double-clicking Generate guide creates one job; double-clicking Create link creates one invite", async ({ page }, info) => {
    const title = `Double Submit ${info.project.name} ${Date.now()}`;
    await page.goto("/dashboard/jobs/new");
    await page.getByLabel("Job title").fill(title);
    await page.getByLabel("Job description").fill("A description that is long enough for the form to accept it as a real job description text.");
    await page.getByRole("button", { name: "Generate interview guide" }).dblclick();
    await page.waitForURL((u) => /^\/dashboard\/jobs\/(?!new$)[^/]+$/.test(u.pathname));
    const jobId = page.url().split("/").pop()!;
    await page.goto("/dashboard");
    await expect(page.getByRole("link", { name: title })).toHaveCount(1);

    await page.goto(`/dashboard/jobs/${jobId}`);
    await publishGuide(page);
    const who = person(info, "dblinvite");
    // w5: invite fields live in the "Invite candidates" dialog; labels end in "(required)".
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    await page.getByLabel(/^Candidate name/).fill(who.name);
    await page.getByLabel(/^Email/).fill(who.email);
    await page.getByRole("button", { name: "Create link" }).dblclick();
    await expect(page.getByLabel(/^Interview link for /).first()).toBeVisible();
    await page.goto(`/dashboard/jobs/${jobId}`);
    await expect(page.getByRole("listitem").filter({ hasText: who.email })).toHaveCount(1);
  });
});

// ---------------------------------------------------------------------------------------------
test.describe("charter: navigation and tabs", () => {
  test("E2 back and forward mid-interview resume at the same question without a duplicate turn", async ({ page, anon }, info) => {
    const jobId = await ensureJob(page, info);
    const link = await createInvite(page, jobId, person(info, "back"));
    const ctx = await anon();
    const cand = await ctx.newPage();
    await cand.goto("/login"); // something to go back to
    await joinText(cand, link);
    await waitForTurn(cand);
    await sendAnswer(cand, ANSWERS[0]!);
    await waitForTurn(cand);
    const before = (await captionOf(cand).innerText()).trim();
    const turnsBefore = await turnsOf(ctx);

    await cand.goBack();
    await expect(cand).toHaveURL(/\/login$/);
    await cand.goForward();
    await waitForTurn(cand);
    expect((await captionOf(cand).innerText()).trim()).toBe(before);
    expect(await turnsOf(ctx)).toEqual(turnsBefore);
    await sendAnswer(cand, ANSWERS[1]!);
    await waitForTurn(cand);
    expect(alternates(await turnsOf(ctx))).toBe(true);
  });

  test("E3 an answer typed in a stale second tab is refused instead of being filed under a question it never saw", async ({ page, anon }, info) => {
    const { ctx, cand: tabA, link } = await startedCandidate(page, anon, info, "twotabs");
    const tabB = await ctx.newPage();
    await tabB.goto(link);
    await waitForTurn(tabB);
    const staleQuestion = (await captionOf(tabB).innerText()).replace(/^Anna:\s*/, "").trim();

    await sendAnswer(tabA, ANSWERS[0]!);
    await waitForTurn(tabA);
    const newQuestion = (await captionOf(tabA).innerText()).replace(/^Anna:\s*/, "").trim();
    expect(newQuestion).not.toBe(staleQuestion);

    // Tab B still shows the first question and the candidate answers it there.
    const turn = tabB.waitForResponse((r) => r.url().endsWith("/api/interview/turn") && r.request().method() === "POST");
    await tabB.locator("#answer").fill("ANSWER TYPED IN THE STALE TAB");
    await tabB.getByRole("button", { name: "Send", exact: true }).click();
    const res = await turn;
    const turns = await turnsOf(ctx);
    const stale = turns.findIndex((t) => t.text.includes("ANSWER TYPED IN THE STALE TAB"));
    info.annotations.push({ type: "evidence", description: `stale-tab POST status ${res.status()}; transcript roles ${turns.map((t) => t.role[0]).join("")}; stale answer at index ${stale}` });
    expect(
      res.status() === 200 && stale > 0 && turns[stale - 1]!.text.includes(newQuestion.slice(0, 40)),
      `the stale answer was stored as the reply to "${newQuestion.slice(0, 60)}…", a question the candidate never saw in that tab`,
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
test.describe("charter: awkward answers", () => {
  test("E4 a 6000-character answer is accepted, one more character is refused cleanly, and the review page copes with it", async ({ page, anon }, info) => {
    const { ctx, cand, jobId, who } = await startedCandidate(page, anon, info, "long");
    const tooLong = await rawTurn(ctx, "y".repeat(6001));
    expect(tooLong.status()).toBe(400);
    expect(await turnsOf(ctx)).toHaveLength(1);

    const unbroken = "x".repeat(6000);
    await sendAnswer(cand, unbroken);
    await waitForTurn(cand);
    const mine = (await turnsOf(ctx)).filter((t) => t.role === "candidate");
    expect(mine).toHaveLength(1);
    expect(mine[0]!.text).toHaveLength(6000);

    const id = await candidateIdFor(page, jobId, who.email);
    await page.goto(`/dashboard/candidates/${id}`);
    await expect(page.getByText("x".repeat(50)).first()).toBeVisible();
    const r = await overflowsHorizontally(page);
    expect(r.over, `review page scrolls sideways by ${r.over}px with a long unbroken answer; culprit: ${r.widest}`).toBeLessThanOrEqual(0);
  });

  test("E5 empty and whitespace-only answers are never recorded", async ({ page, anon }, info) => {
    const { ctx, cand } = await startedCandidate(page, anon, info, "blank");
    for (const text of ["", "   ", "\n\n\t ", "​"]) {
      const res = await rawTurn(ctx, text);
      // A zero-width space is not whitespace to String.trim, so only the first three must be refused.
      if (text !== "​") expect(res.status(), JSON.stringify(text)).toBe(400);
    }
    const box = cand.locator("#answer");
    await box.fill("   ");
    await expect(cand.getByRole("button", { name: "Send" })).toBeDisabled();
    await box.press("Enter");
    await cand.waitForTimeout(500);
    const turns = await turnsOf(ctx);
    expect(turns.filter((t) => t.role === "candidate").length, "blank answers must not create candidate turns").toBe(turns.some((t) => t.text === "​") ? 1 : 0);
  });

  test("E6 emoji and right-to-left text survive the transcript, the search and the CSV", async ({ page, anon }, info) => {
    const jobId = await ensureJob(page, info);
    const who = { name: "مريم Zoë 👩🏽‍💻", email: person(info, "rtl").email };
    const link = await createInvite(page, jobId, who);
    const ctx = await anon();
    const cand = await ctx.newPage();
    await joinText(cand, link);
    await waitForTurn(cand);
    await expect(captionOf(cand)).toContainText("مريم");
    const answer = `مرحبا بكم، أنا مطور واجهات 👩🏽‍💻 — שלום עולם 🇸🇬 ${ANSWERS[0]}`;
    await sendAnswer(cand, answer);
    await waitForTurn(cand);
    expect((await turnsOf(ctx)).find((t) => t.role === "candidate")!.text).toBe(answer);

    const id = await candidateIdFor(page, jobId, who.email);
    await page.goto(`/dashboard/candidates/${id}`);
    await expect(page.getByRole("heading", { name: who.name })).toBeVisible();
    await page.getByLabel("Search the transcript").fill("👩🏽‍💻");
    await expect(page.getByRole("status").filter({ hasText: /turns match/ })).toContainText("1 of");
    await openDisclosure(page, "Notes"); // closed disclosure since Wave 5
    await page.getByLabel("Note", { exact: true }).fill("ملاحظة 👍\nسطر ثان");
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(async () => {
      await page.reload();
      await openDisclosure(page, "Notes"); // closed again after a reload
      await expect(page.getByLabel("Note", { exact: true })).toHaveValue("ملاحظة 👍\nسطر ثان", { timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
  });
});

// ---------------------------------------------------------------------------------------------
test.describe("charter: editing a guide into invalid states", () => {
  const issuesBox = (page: Page) => page.locator("div[role='alert']").filter({ hasText: "Fix these" });

  test("E7a a blank question blocks publishing with a message a recruiter can read", async ({ page }) => {
    const jobId = await createJob(page, "Guide edge cases A");
    await openRound(page, 1); // w5: rounds are collapsed disclosures
    await page.getByLabel("Question 1, round 1", { exact: true }).fill("");
    await page.getByRole("button", { name: "Publish guide" }).click();
    await expect(issuesBox(page)).toBeVisible();
    const text = await issuesBox(page).innerText();
    expect(text, "the message exposes internal field paths").not.toMatch(/rounds\.\d|questions\.\d/);
    await page.goto(`/dashboard/jobs/${jobId}`);
    await expect(page.getByRole("button", { name: "Publish guide" })).toBeVisible(); // still a draft
  });

  test("E7b a guide with no scored competency cannot be published", async ({ page }) => {
    await createJob(page, "Guide edge cases B");
    const remove = page.getByRole("button", { name: /^Remove competency / });
    // w5: competencies are in each round's closed "Scoring" disclosure and only one round is open at a time: open the next scored round, remove its competencies, repeat.
    while (await openScoredRound(page)) {
      while ((await remove.count()) > 0) await remove.first().click();
    }
    await page.getByRole("button", { name: "Publish guide" }).click();
    await expect(issuesBox(page)).toContainText("At least one round must score a competency");
    await expect(page.getByRole("button", { name: "Invite", exact: true })).toHaveCount(0); // w5: the Invite button appears only on a published job
  });

  test("E7c round minutes that exceed the interview length block publishing; the draft still saves", async ({ page }) => {
    await createJob(page, "Guide edge cases C");
    await openRound(page, 1); // w5: the minutes input is inside the closed round
    await page.locator("input[type='number']").first().fill("45");
    // The over-length warning is now an "Over by N min" chip (icon plus words) beside the total, not a red class.
    await expect(page.getByText(/of 30 min planned/)).toBeVisible();
    await expect(page.getByText(/^Over by \d+ min$/)).toBeVisible();
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("status").filter({ hasText: /Saved \d{2}:\d{2}/ })).toBeVisible(); // SaveStatus now reads "Saved HH:MM"
    await page.getByRole("button", { name: "Publish guide" }).click();
    await expect(issuesBox(page)).toContainText("over the 30 min interview length");
    await expect(page.getByRole("button", { name: "Invite", exact: true })).toHaveCount(0); // w5: see E7b
  });

  test("E7d questions and rounds cannot be removed below the minimum", async ({ page }) => {
    await createJob(page, "Guide edge cases D");
    await expect(page.getByLabel("Remove question 1, round 1", { exact: true })).toBeDisabled(); // 3 questions: the floor
    const roundRemove = page.getByRole("button", { name: /^Remove round / });
    // The template has 6 rounds; remove down to 3 and the last Remove buttons must lock.
    // Rounds are now collapsed list items (li#round-N, no section.card); a round's Remove button is inside its disclosure, so open the first before each click.
    const rounds = page.locator("li[id^='round-']");
    for (let i = 0; i < 3; i++) {
      await openRound(page, 1); // w5: first() would match 5 nested summaries (round, Scoring, ...): the round's own is the first
      await rounds.first().getByRole("button", { name: /^Remove round / }).click();
    }
    await expect(rounds).toHaveCount(3);
    await openRound(page, 1);
    await expect(rounds.first().getByRole("button", { name: /^Remove round / })).toBeDisabled();
    void roundRemove;
  });

  test("E7e the wrap-up must stay last", async ({ page }) => {
    await createJob(page, "Guide edge cases E");
    await openRound(page, await page.locator("li[id^='round-']").count()); // w5: the last round's type select is inside its closed disclosure
    await page.getByLabel(/^Type of round /).last().selectOption("intro");
    await page.getByRole("button", { name: "Publish guide" }).click();
    await expect(issuesBox(page)).toContainText("wrap-up");
  });
});

// ---------------------------------------------------------------------------------------------
test.describe("charter: reverting and regenerating", () => {
  test("E8 a published job with candidates cannot be reverted; one without can, and re-publishes cleanly", async ({ page }, info) => {
    const withPeople = await ensureJob(page, info);
    await createInvite(page, withPeople, person(info, "keeps"));
    await page.goto(`/dashboard/jobs/${withPeople}`);
    await expect(page.getByRole("button", { name: "Revert to draft to edit" })).toHaveCount(0);

    const jobId = await createJob(page, "Revert probe");
    await publishGuide(page);
    await openDisclosure(page, "Interview guide"); // w5: the revert button sits inside the closed "Interview guide" disclosure
    await page.getByRole("button", { name: "Revert to draft to edit" }).click();
    await expect(page.getByRole("button", { name: "Publish guide" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Invite", exact: true })).toHaveCount(0); // w5: invite is a button on a published job
    await publishGuide(page);
    await expect(page.getByRole("button", { name: "Invite", exact: true })).toBeVisible();
    void jobId;
  });

  test("E9 regenerating an invite link kills the old link and the new one works", async ({ page, anon }, info) => {
    const jobId = await ensureJob(page, info);
    const who = person(info, "regen");
    const oldLink = await createInvite(page, jobId, who);

    await page.goto(`/dashboard/jobs/${jobId}`);
    const row = page.getByRole("listitem").filter({ hasText: who.email });
    await row.getByRole("button", { name: "New link" }).dblclick();
    const fresh = await page.getByLabel(/^Interview link for /).first().inputValue();
    expect(fresh).not.toBe(oldLink);

    const ctx = await anon();
    const oldPage = await ctx.newPage();
    await oldPage.goto(oldLink);
    await expect(oldPage.getByRole("heading", { name: "This link is not valid" })).toBeVisible();
    const newPage = await (await anon()).newPage();
    await newPage.goto(fresh);
    await expect(newPage.getByRole("heading", { name: JOB_TITLE })).toBeVisible();
    await expect(newPage.getByRole("heading", { name: "Your interviewer is an AI" })).toBeVisible();

    // Once the candidate has started, no new link is offered.
    await joinText(newPage, fresh);
    await page.goto(`/dashboard/jobs/${jobId}`);
    await expect(page.getByRole("listitem").filter({ hasText: who.email }).getByRole("button", { name: "New link" })).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------------------------
test.describe("charter: signing out mid-review", () => {
  async function signedIn(anon: () => Promise<BrowserContext>) {
    const ctx = await anon();
    const page = await ctx.newPage();
    await login(page);
    await page.waitForURL("**/dashboard");
    return { ctx, page };
  }

  /** Tab A shows a review page; tab B of the same browser signs out; then tab A clicks Hold. */
  async function holdFromSignedOutTab(shared: Page, anon: () => Promise<BrowserContext>, info: Parameters<typeof person>[0]) {
    const done = await ensureCompleted(shared, anon, info);
    const { ctx, page: tabA } = await signedIn(anon);
    await tabA.goto(`/dashboard/candidates/${done.candidateId}`);
    await expect(tabA.getByRole("note")).toBeVisible();
    const hold = tabA.getByRole("button", { name: "Hold" });
    const before = await hold.getAttribute("aria-pressed");
    const tabB = await ctx.newPage();
    await tabB.goto("/dashboard");
    await tabB.getByRole("button", { name: "Sign out" }).click();
    await expect(tabB).toHaveURL(/\/login$/);
    await hold.click();
    return { done, tabA, before };
  }

  test("E10a1 an action from a tab that was signed out elsewhere changes nothing", async ({ page: shared, anon, pageErrors }, info) => {
    const { done, tabA, before } = await holdFromSignedOutTab(shared, anon, info);
    await tabA.waitForTimeout(1500);
    pageErrors.length = 0; // a crash in tab A is E10a2's subject; this test is only about the data
    const { page: again } = await signedIn(anon);
    await again.goto(`/dashboard/candidates/${done.candidateId}`);
    expect(await again.getByRole("button", { name: "Hold" }).getAttribute("aria-pressed")).toBe(before);
  });

  test("E10a2 the signed-out tab is sent to the login page, not to a crash screen", async ({ page: shared, anon, pageErrors }, info) => {
    const { tabA } = await holdFromSignedOutTab(shared, anon, info);
    await tabA.waitForTimeout(500);
    const crashed = pageErrors.length > 0;
    pageErrors.length = 0;
    await expect(tabA, `tab A is stuck on an error page instead of the login screen (uncaught error: ${crashed})`).toHaveURL(/\/login/);
  });

  test("E10b the old session cookie stops working after signing out", async ({ anon }) => {
    const { ctx, page } = await signedIn(anon);
    const cookie = (await ctx.cookies()).find((c) => c.name.toLowerCase().includes("recruiter") || c.httpOnly);
    expect(cookie, "no session cookie found").toBeTruthy();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    const replay = await (await anon()).request.get("/dashboard", { headers: { cookie: `${cookie!.name}=${cookie!.value}` }, maxRedirects: 0 });
    expect(replay.status(), "the signed-out session cookie still opens /dashboard").toBeGreaterThanOrEqual(300);
  });

  test("E10c the Back button after signing out does not show the candidate again", async ({ page: shared, anon }, info) => {
    const done = await ensureCompleted(shared, anon, info);
    const { page } = await signedIn(anon);
    await page.goto(`/dashboard/candidates/${done.candidateId}`);
    await expect(page.getByRole("heading", { name: done.name })).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goBack();
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(done.name), "candidate details are visible after sign-out via Back").toHaveCount(0);
  });
});
