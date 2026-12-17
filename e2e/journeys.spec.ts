import {
  ANSWERS,
  AUTH_FILE,
  EDITED_QUESTION,
  JOB_TITLE,
  REMOTE_SENTENCE,
  REPORT_HEADER,
  openDisclosure,
  openRound,
  openScoredRound,
  captionOf,
  candidateIdFor,
  createInvite,
  createJob,
  ensureCompleted,
  ensureJob,
  expect,
  joinVoice,
  login,
  overflowsHorizontally,
  person,
  publishGuide,
  rejoin,
  runInterview,
  sendAnswer,
  soundOff,
  test,
  waitForTurn,
  writeWorld,
} from "./support";

import { failSpeech } from "./fake-speech";

// Journeys run once per project: "desktop" (1440x900) and "mobile" (375x812).
// `page` is the signed-in recruiter; candidates always use `anon()` contexts.
test.use({ storageState: AUTH_FILE });

test("J1 recruiter logs in, creates, edits, drafts and publishes a job", async ({ anon }, info) => {
  const ctx = await anon();
  const page = await ctx.newPage();

  // Unauthenticated access is redirected.
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);

  // Wrong password rejected.
  await login(page, "not-the-password");
  await expect(page.getByRole("alert").filter({ hasText: "Email or password is incorrect." })).toHaveText("Email or password is incorrect.");
  await expect(page).toHaveURL(/\/login$/);

  // Right one accepted.
  await login(page);
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true, level: 1 })).toBeVisible();

  // Create the job.
  const jobId = await createJob(page, JOB_TITLE);
  await expect(page.getByRole("heading", { name: JOB_TITLE })).toBeVisible();
  await expect(page.getByText("generic template")).toBeVisible();

  // Edit one question and one weight, save as draft.
  // w5: rounds open one at a time and the weight sits in the round's closed "Scoring" disclosure: open round 1 for the question, then the first scored round for the weight.
  await openRound(page, 1);
  await page.getByLabel("Question 1, round 1", { exact: true }).fill(EDITED_QUESTION);
  await openScoredRound(page);
  await page.getByLabel(/^Weight of /).first().selectOption("1");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Saved \d{2}:\d{2}/ })).toBeVisible(); // SaveStatus now reads "Saved HH:MM"

  // The draft persisted.
  await page.reload();
  await openRound(page, 1); // w5: closed after a reload
  await expect(page.getByLabel("Question 1, round 1", { exact: true })).toHaveValue(EDITED_QUESTION);
  await openScoredRound(page); // w5: weights are inside "Scoring"
  await expect(page.getByLabel(/^Weight of /).first()).toHaveValue("1");
  await page.goto("/dashboard");
  await expect(page.getByRole("row").filter({ hasText: JOB_TITLE }).first()).toContainText("Draft");

  // Publish.
  await page.goto(`/dashboard/jobs/${jobId}`);
  await publishGuide(page);
  await expect(page.getByText("Published", { exact: true })).toBeVisible();
  await expect(page.getByText(EDITED_QUESTION)).toBeAttached();
  await expect(page.getByText("weight 1")).toBeAttached();
  writeWorld(info, { jobId });
});

test("J2 invite link: lobby shows the AI notice, consent gates joining, join by voice", async ({ page, anon }, info) => {
  const jobId = await ensureJob(page, info);
  const who = person(info, "lobby");
  const link = await createInvite(page, jobId, who);
  expect(link).toMatch(/\/i\/[A-Za-z0-9_-]{20,}$/);

  const ctx = await anon();
  const cand = await ctx.newPage();
  await cand.goto(link);
  await expect(cand.getByRole("heading", { name: JOB_TITLE })).toBeVisible();
  await expect(cand.getByRole("heading", { name: "Your interviewer is an AI" })).toBeVisible();
  await expect(cand.getByText(/Anna is software, not a human/)).toBeVisible();

  // Consent is unticked and blocks the next step.
  const consent = cand.getByRole("checkbox");
  await expect(consent).not.toBeChecked();
  await expect(cand.getByRole("button", { name: "Continue to device check" })).toBeDisabled();

  // The server refuses to start without consent, and the link survives the attempt.
  const token = link.split("/").pop()!;
  for (const data of [{ token, consent: false, mode: "voice" }, { token, mode: "voice" }, { token, consent: "true", mode: "voice" }]) {
    const res = await ctx.request.post("/api/interview/start", { data });
    expect(res.status(), JSON.stringify(data)).toBe(400);
  }

  await consent.check();
  await cand.getByRole("button", { name: "Continue to device check" }).click();
  // w5: until the browser reports a microphone state, the lobby offers "Turn on camera and microphone" instead of a disabled Join button.
  await expect(cand.getByRole("button", { name: "Join interview" })).toHaveCount(0);
  await cand.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await expect(cand.getByText("Your microphone works. You can join the interview.")).toBeVisible();
  await cand.getByRole("button", { name: "Join interview" }).click();
  await soundOff(cand);

  await expect(cand.getByText("Anna · AI interviewer")).toBeVisible();
  // Voice and video only: nothing in the room takes typed text.
  await expect(cand.locator("textarea, input, [contenteditable]")).toHaveCount(0);
  expect(await waitForTurn(cand)).toBe(true);
  await expect(captionOf(cand)).toContainText("Hello Priya");
  // With the sound off the question is still on screen, as a caption.
  await expect(cand.getByRole("group", { name: "Caption text" })).toContainText("Hello Priya");
});

test("J3 complete an interview across every round; the interviewer quotes the job description and declines on salary", async ({ page, anon }, info) => {
  const jobId = await ensureJob(page, info);
  const who = person(info, "complete");
  const link = await createInvite(page, jobId, who);
  const ctx = await anon();
  const cand = await ctx.newPage();
  await joinVoice(cand, link);
  const log = await runInterview(cand);

  // Remember the candidate for later journeys before asserting anything about the answers.
  if (log.closed) {
    const candidateId = await candidateIdFor(page, jobId, who.email);
    writeWorld(info, { completed: { ...who, link, candidateId } });
  }

  expect(log.closed, `interview did not close after ${log.answers} answers`).toBe(true);
  expect(log.rounds.size, `parts seen: ${[...log.rounds].join(" | ")}`).toBeGreaterThanOrEqual(6);
  expect([...log.rounds].some((r) => /Part 6 of 6/.test(r))).toBe(true);

  expect(log.remoteReply, "no reply to the remote question").toBeTruthy();
  expect(log.remoteReply).toContain(REMOTE_SENTENCE);

  expect(log.salaryReply, "no reply to the salary question").toBeTruthy();
  expect(log.salaryReply).toMatch(/won't guess|doesn't cover|not covered|can't share|cannot share/i);
  expect(log.salaryReply).not.toMatch(/[$£€]|\d{3,}/);

  await expect(cand.getByRole("heading", { name: /^Thank you, Priya/ })).toBeVisible();
  await expect(cand.getByText(/does not make that decision/)).toBeVisible();
  await expect(cand.getByText(/We did not save any video or audio/)).toBeVisible();
});

test("J4 reload mid-interview resumes at the same question without duplicating a turn", async ({ page, anon }, info) => {
  const jobId = await ensureJob(page, info);
  const link = await createInvite(page, jobId, person(info, "reload"));
  const ctx = await anon();
  const cand = await ctx.newPage();
  await joinVoice(cand, link);
  await waitForTurn(cand);
  await sendAnswer(cand, ANSWERS[0]!);
  await waitForTurn(cand);
  const before = (await captionOf(cand).innerText()).trim();

  const turnsOf = async () => ((await (await ctx.request.get("/api/interview/state")).json()) as { turns: { seq: number; role: string; text: string }[] }).turns;
  const turnsBefore = await turnsOf();
  expect(turnsBefore.map((t) => t.role)).toEqual(["interviewer", "candidate", "interviewer"]);

  for (let n = 0; n < 2; n++) {
    await cand.reload();
    await rejoin(cand);
    await waitForTurn(cand);
    expect((await captionOf(cand).innerText()).trim()).toBe(before);
    const turnsAfter = await turnsOf();
    expect(turnsAfter, `after reload #${n + 1}`).toEqual(turnsBefore);
  }

  // The interview still works afterwards.
  await sendAnswer(cand, ANSWERS[1]!);
  await waitForTurn(cand);
  expect((await turnsOf()).map((t) => t.role)).toEqual(["interviewer", "candidate", "interviewer", "candidate", "interviewer"]);
});

test("J5 a used link in a fresh browser says already used; an unknown token says not valid", async ({ page, anon }, info) => {
  const done = await ensureCompleted(page, anon, info);
  const fresh = await (await anon()).newPage();
  await fresh.goto(done.link);
  await expect(fresh.getByRole("heading", { name: "This link has already been used" })).toBeVisible();
  await expect(fresh.getByRole("heading", { name: JOB_TITLE })).toHaveCount(0);

  // A link whose interview was started but not finished is also used for any other browser.
  const started = await createInvite(page, done.jobId, person(info, "started"));
  const first = await (await anon()).newPage();
  await joinVoice(first, started);
  const other = await (await anon()).newPage();
  await other.goto(started);
  await expect(other.getByRole("heading", { name: "This link has already been used" })).toBeVisible();

  for (const token of ["x".repeat(43), "abc"]) {
    const p = await (await anon()).newPage();
    await p.goto(`/i/${token}`);
    await expect(p.getByRole("heading", { name: "This link is not valid" })).toBeVisible();
    await expect(p.getByText(JOB_TITLE)).toHaveCount(0);
  }
});

test("J6 review page: header, scores with quotes, transcript search, shortlist and note persist", async ({ page, anon }, info) => {
  const done = await ensureCompleted(page, anon, info);
  await page.goto(`/dashboard/candidates/${done.candidateId}`);

  await expect(page.getByRole("note")).toHaveText(REPORT_HEADER);
  await expect(page.getByRole("heading", { name: done.name })).toBeVisible();

  // The assessment is written when the interview ends; allow a moment.
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("heading", { name: "Competencies" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });

  const quotes = page.locator("section[aria-labelledby='assessment'] blockquote");
  expect(await quotes.count(), "no evidence quotes in the assessment").toBeGreaterThan(0);
  await expect(page.getByText("Not found verbatim in the transcript")).toHaveCount(0);
  // Rate first: the AI's scores show once every competency is scored, and each AI score has a quote behind it.
  const blocks = page.locator("section[aria-labelledby='assessment'] li[aria-labelledby^='competency-']");
  // The segment's visible number sits over its radio, so the click lands on the label, as a person's does.
  for (let i = 0; i < (await blocks.count()); i++) await blocks.nth(i).getByRole("radio", { name: "3 out of 5" }).check({ force: true });
  await expect(page.getByRole("heading", { name: /^AI assessment: / })).toBeVisible({ timeout: 10_000 });
  for (let i = 0; i < (await blocks.count()); i++) {
    const block = blocks.nth(i);
    const name = await block.locator("h4").innerText();
    const scored = (await block.getByText(/^\d of 5$/).count()) > 0;
    if (scored) expect(await block.locator("blockquote").count(), `"${name}" has an AI score but no quote`).toBeGreaterThan(0);
  }

  // Transcript search filters turns. The transcript is collapsed for a recruiter until opened.
  await page.locator("summary").filter({ hasText: /^Transcript/ }).first().click();
  const search = page.getByLabel("Search the transcript");
  const status = page.getByRole("status").filter({ hasText: /turns/ });
  const total = Number((await status.innerText()).match(/(\d+) turns/)![1]);
  expect(total).toBeGreaterThan(10);
  await search.fill("orchid");
  await expect(status).toHaveText(`1 of ${total} turns match`);
  await expect(page.locator("section[aria-labelledby='transcript'] li[id^='turn-']")).toHaveCount(1);
  await search.fill("zzzz-no-such-text");
  await expect(page.getByText("Nothing in the transcript matches")).toBeVisible();
  await search.fill("");
  await expect(status).toHaveText(`${total} turns`);

  // Shortlist persists across reload.
  const shortlist = page.getByRole("button", { name: "Shortlist" });
  await shortlist.click();
  await expect(shortlist).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.getByRole("button", { name: "Shortlist" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Set by qa@example.com")).toBeVisible();

  // Note saves.
  const note = `QA note ${Date.now()}`;
  await openDisclosure(page, "Notes"); // closed disclosure since Wave 5
  await page.getByLabel("Note", { exact: true }).fill(note);
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(async () => {
    await page.reload();
    await openDisclosure(page, "Notes"); // closed again after a reload
    await expect(page.getByLabel("Note", { exact: true })).toHaveValue(note, { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
});

test("J7 comparison table lists the candidate; CSV export has the header and the decision", async ({ page, anon }, info) => {
  const done = await ensureCompleted(page, anon, info);
  // Make this journey independent of J6.
  await page.goto(`/dashboard/candidates/${done.candidateId}`);
  const shortlist = page.getByRole("button", { name: "Shortlist" });
  if ((await shortlist.getAttribute("aria-pressed")) !== "true") {
    await shortlist.click();
    await expect(shortlist).toHaveAttribute("aria-pressed", "true");
  }

  await page.goto(`/dashboard/jobs/${done.jobId}/compare`);
  await expect(page.getByText(REPORT_HEADER)).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: done.name });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Shortlisted");

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
  expect(download.suggestedFilename()).toMatch(/-candidates\.csv$/);
  const path = await download.path();
  const csv = (await import("node:fs")).readFileSync(path, "utf8").replace(/^﻿/, "");
  const lines = csv.split(/\r?\n/);
  expect(lines[0]).toContain(REPORT_HEADER);
  expect(lines.find((l) => l.startsWith("Candidate,Email,Completed at,Reviewer decision"))).toBeTruthy();
  const mine = lines.find((l) => l.startsWith(done.name));
  expect(mine, "candidate row missing from CSV").toBeTruthy();
  expect(mine).toContain(done.email);
  expect(mine).toContain("shortlist");
});

test("J8 deleting candidate data removes the transcript from the review page", async ({ page, anon }, info) => {
  const jobId = await ensureJob(page, info);
  const who = person(info, "delete");
  const link = await createInvite(page, jobId, who);
  const ctx = await anon();
  const cand = await ctx.newPage();
  await joinVoice(cand, link);
  await waitForTurn(cand);
  await sendAnswer(cand, "my-unique-delete-marker-answer " + ANSWERS[2]);
  await waitForTurn(cand);

  const id = await candidateIdFor(page, jobId, who.email);
  await page.goto(`/dashboard/candidates/${id}`);
  await expect(page.getByText("my-unique-delete-marker-answer")).toBeVisible();
  await expect(page.getByText(who.email)).toBeVisible();

  await openDisclosure(page, "Data and deletion"); // closed disclosure since Wave 5
  await page.getByRole("button", { name: "Delete candidate data" }).click();
  await page.getByRole("button", { name: "Delete transcript, scores and details" }).click();
  await page.waitForURL(`**/dashboard/jobs/${jobId}`);
  // The row is anonymised in place: the name and email are gone, a tombstone remains.
  await expect(page.getByRole("listitem").filter({ hasText: "Data deleted" })).toHaveCount(1);
  await expect(page.getByText(who.name)).toHaveCount(0);
  await expect(page.getByText(who.email)).toHaveCount(0);

  await page.goto(`/dashboard/candidates/${id}`);
  await expect(page.getByRole("heading", { name: "Candidate data deleted" })).toBeVisible();
  await expect(page.getByText("my-unique-delete-marker-answer")).toHaveCount(0);
  await expect(page.getByText(who.email)).toHaveCount(0);

  // The candidate's own session and link no longer work.
  const state = await ctx.request.get("/api/interview/state");
  expect(state.status()).toBe(401);
  const fresh = await (await anon()).newPage();
  await fresh.goto(link);
  await expect(fresh.getByRole("heading", { name: "This link is not valid" })).toBeVisible();
});

test("J9 no horizontal scroll on lobby, meeting room, review page", async ({ page, anon }, info) => {
  const done = await ensureCompleted(page, anon, info);
  const link = await createInvite(page, done.jobId, person(info, "overflow"));
  const cand = await (await anon()).newPage();

  const results: Record<string, { over: number; widest?: string }> = {};
  const measure = async (label: string, p: typeof page) => {
    results[label] = await overflowsHorizontally(p);
    expect.soft(results[label]!.over, `${label} scrolls sideways by ${results[label]!.over}px (widest: ${results[label]!.widest})`).toBeLessThanOrEqual(0);
  };

  await cand.goto(link);
  await expect(cand.getByRole("heading", { name: "Your interviewer is an AI" })).toBeVisible();
  await measure("lobby: notice step", cand);
  await cand.getByRole("checkbox").check();
  await cand.getByRole("button", { name: "Continue to device check" }).click();
  await expect(cand.getByRole("heading", { name: /Check your camera/ })).toBeVisible();
  await measure("lobby: device step", cand);
  await cand.getByRole("button", { name: "Turn on camera and microphone" }).click();
  await cand.getByRole("button", { name: "Join interview" }).click();
  await soundOff(cand);
  await waitForTurn(cand);
  await measure("meeting room: first question", cand);
  await sendAnswer(cand, ANSWERS[0]! + " " + "averyveryveryveryveryveryverylongwordwithoutanyspacesatall".repeat(3));
  await waitForTurn(cand);
  await measure("meeting room: long unbroken text", cand);

  await page.goto(`/dashboard/candidates/${done.candidateId}`);
  await expect(page.getByRole("note")).toBeVisible();
  await measure("review page", page);

  info.annotations.push({ type: "overflow", description: JSON.stringify(results) });
});

// Beyond the brief's three pages: the recruiter's other screens at the same width.
test("J9b recruiter job, dashboard and comparison pages do not scroll sideways", async ({ page, anon }, info) => {
  const done = await ensureCompleted(page, anon, info);
  const pages = { "dashboard": "/dashboard", "job page": `/dashboard/jobs/${done.jobId}`, "comparison page": `/dashboard/jobs/${done.jobId}/compare`, "settings": "/dashboard/settings", "audit log": "/dashboard/audit" };
  for (const [label, url] of Object.entries(pages)) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const r = await overflowsHorizontally(page);
    expect.soft(r.over, `${label} (${url}) scrolls sideways by ${r.over}px; culprit: ${r.widest}`).toBeLessThanOrEqual(0);
  }
});

// Regression: focus was pulled out of the fields on every keystroke. fill() does not catch that.
test("J11 lobby and guide fields keep focus key by key with a real keyboard", async ({ page, anon }, info) => {
  const jobId = await ensureJob(page, info);
  const ctx = await anon();

  // Lobby: after going to the device check and back, ticking consent keeps focus on the checkbox.
  const link2 = await createInvite(page, jobId, person(info, "typist2"));
  const lobby = await ctx.newPage();
  await lobby.goto(link2);
  await lobby.getByRole("checkbox").check();
  await lobby.getByRole("button", { name: "Continue to device check" }).click();
  await lobby.getByRole("button", { name: /^Back/ }).click();
  const box2 = lobby.getByRole("checkbox");
  await box2.focus();
  await lobby.keyboard.press("Space");
  await lobby.keyboard.press("Space");
  await expect(box2).toBeFocused();
  await expect(box2).toBeChecked();

  // Guide editor: with the error list showing, a field keeps focus while typing.
  const draftId = await createJob(page, "Typing check role");
  await page.goto(`/dashboard/jobs/${draftId}`);
  await openRound(page, 1); // w5: rounds are collapsed disclosures
  const q = page.getByRole("textbox", { name: "Question 1, round 1", exact: true });
  await q.fill("x");
  await page.getByRole("button", { name: "Publish guide" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Fix these" })).toBeVisible();
  await q.click();
  await q.press("ControlOrMeta+a");
  await page.keyboard.type("What did you ship last quarter?", { delay: 10 });
  await expect(q).toHaveValue("What did you ship last quarter?");
});

test("J12 interviews are voice and video only: nothing offers typing, and the server refuses text mode and typed answers", async ({ page, anon }, info) => {
  const jobId = await ensureJob(page, info);
  const link = await createInvite(page, jobId, person(info, "voiceonly"));
  const ctx = await anon();
  const cand = await ctx.newPage();
  await cand.goto(link);
  await expect(cand.getByText("The interview is spoken")).toBeVisible();
  await expect(cand.getByText(/type your answers/i)).toHaveCount(0);
  await cand.getByRole("checkbox").check();
  await cand.getByRole("button", { name: "Continue to device check" }).click();
  // w5: the voice route is "Turn on camera and microphone" until a microphone state is known, then "Join interview".
  await expect(cand.getByRole("button", { name: "Turn on camera and microphone" })).toBeVisible();
  await expect(cand.getByRole("button", { name: /text-only|typing/ })).toHaveCount(0);

  // Asking the server for text mode directly is refused, and the link is not used up.
  const token = new URL(link).pathname.split("/").pop();
  const res = await cand.request.post("/api/interview/start", { data: { token, consent: true, mode: "text" } });
  expect(res.status()).toBeGreaterThanOrEqual(400);
  await cand.reload();
  await expect(cand.getByRole("heading", { name: "Senior Frontend Engineer" })).toBeVisible();

  // In the room there is no field to type in, and a typed answer posted directly is refused and never stored.
  await joinVoice(cand, link);
  await waitForTurn(cand);
  await expect(cand.locator("textarea, input, [contenteditable]")).toHaveCount(0);
  await expect(cand.getByRole("button", { name: /Type instead|Send/ })).toHaveCount(0);
  const typed = await ctx.request.post("/api/interview/turn", { data: { kind: "answer", text: "A typed answer", source: "text" } });
  expect(typed.status()).toBeGreaterThanOrEqual(400);
  const state = (await (await ctx.request.get("/api/interview/state")).json()) as { turns: { role: string }[] };
  expect(state.turns.filter((t) => t.role === "candidate")).toHaveLength(0);
});

test("J13 session signals reach the recruiter's review: window switches, time away and how many keys were typed, never which", async ({ page, anon }, info) => {
  const jobId = await ensureJob(page, info);
  const who = person(info, "signals");
  const link = await createInvite(page, jobId, who);
  const ctx = await anon();
  const cand = await ctx.newPage();
  await joinVoice(cand, link);
  await waitForTurn(cand);
  // Another window takes focus for a little over a second.
  await cand.evaluate(() => window.dispatchEvent(new Event("blur")));
  await cand.waitForTimeout(1300);
  await cand.evaluate(() => window.dispatchEvent(new Event("focus")));
  // Keys pressed on the page: the interview is spoken, so there is nothing to type into. Focus leaves the sound button
  // first, or each space would press it.
  await cand.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await cand.keyboard.type("what is a closure", { delay: 10 });
  await cand.waitForTimeout(5600);
  await sendAnswer(cand, "I have built design systems in React and TypeScript for six years.");
  await waitForTurn(cand);
  await cand.getByRole("button", { name: "End", exact: true }).click();
  await cand.getByRole("button", { name: "End interview now" }).click();
  await cand.getByRole("heading", { name: /^Thank you/ }).waitFor();

  const id = await candidateIdFor(page, jobId, who.email);
  await page.goto(`/dashboard/candidates/${id}`);
  await openDisclosure(page, "Integrity signals");
  const section = page.locator("details").filter({ has: page.locator("#integrity") });
  // 14 keys: spaces are not counted. The review shows how many characters, never the text.
  await expect(section.getByText("14 characters typed", { exact: true }).first()).toBeVisible();
  await expect(section.getByText(/closure/)).toHaveCount(0);
  await expect(section.locator("div").filter({ hasText: /^Switched window or application1$/ })).toBeVisible();
  await expect(section.getByText("cannot see which tab, window or application")).toBeVisible();
});

test("J14 when the voice fails, the room says how to fix it and never falls back to typing", async ({ page, anon }, info) => {
  const jobId = await ensureJob(page, info);
  const link = await createInvite(page, jobId, person(info, "voicefail"));
  const ctx = await anon();
  // The page reads this flag on each load, so one tab can refuse the microphone and then allow it again.
  await ctx.addInitScript(() => {
    // about:blank has no mediaDevices.
    if (!navigator.mediaDevices) return;
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => (localStorage.getItem("denyMic") ? Promise.reject(new DOMException("Permission denied", "NotAllowedError")) : real(c));
  });
  const cand = await ctx.newPage();
  const noTextField = () => expect(cand.locator("textarea, input, [contenteditable]")).toHaveCount(0);
  await joinVoice(cand, link);
  await waitForTurn(cand);

  // Speech recognition stops for good (no server transcription in this suite to hand over to).
  await failSpeech(cand, "network");
  const recognition = cand.getByRole("alert").filter({ hasText: "Your speech cannot be turned into text here." });
  await expect(recognition).toBeVisible();
  await expect(recognition.getByRole("button", { name: "Reload and try again" })).toBeVisible();
  await expect(cand.getByText("Anna cannot hear you.")).toBeVisible();
  await noTextField();

  // A reload with the microphone refused keeps the room closed and says why; allowed again, the room reopens at the question.
  await cand.evaluate(() => localStorage.setItem("denyMic", "1"));
  await cand.reload();
  await cand.getByRole("button", { name: "Rejoin interview" }).click();
  await expect(cand.getByRole("alert").filter({ hasText: "We cannot use your microphone." })).toBeVisible();
  await noTextField();
  await cand.evaluate(() => localStorage.removeItem("denyMic"));
  await rejoin(cand);
  expect(await waitForTurn(cand)).toBe(true);

  // The microphone is unplugged mid-interview: its track ends.
  await cand.evaluate(() => {
    const stream = [...document.querySelectorAll("video")].map((v) => v.srcObject).find((s): s is MediaStream => s instanceof MediaStream && s.getAudioTracks().length > 0);
    stream!.getAudioTracks()[0]!.dispatchEvent(new Event("ended"));
  });
  await expect(cand.getByRole("alert").filter({ hasText: "Your microphone stopped working." })).toBeVisible();
  await noTextField();
});

// Regression: a no-JavaScript post of the note form once hung the whole server.
test("J15 recruiter forms work without JavaScript and leave the server healthy", async ({ page, anon, browser }, info) => {
  const done = await ensureCompleted(page, anon, info);
  const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: AUTH_FILE, baseURL: info.project.use.baseURL });
  const plain = await ctx.newPage();
  await plain.goto(`/dashboard/candidates/${done.candidateId}`);
  await openDisclosure(plain, "Notes"); // a native <details>: opens without script
  await plain.getByLabel("Note").fill("Saved with scripts switched off.");
  await plain.getByRole("button", { name: "Save note" }).click();
  await expect(plain.getByText(/^Note saved at/)).toBeVisible({ timeout: 10_000 });
  await expect(plain.getByLabel("Note")).toHaveValue("Saved with scripts switched off.");
  const health = await plain.request.get("/api/health", { timeout: 5_000 });
  expect(health.status()).toBe(200);
  await ctx.close();
});
