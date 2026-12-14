import { createClient } from "@libsql/client";
import { expect, test } from "@playwright/test";
import { activeDescription, ariaSnap, axe, contrast, createInvite, focusAudit, login, save, targets, writeSeed, type Seed } from "./lib";

test.describe.configure({ mode: "serial" });

const seed: Seed = { jobId: "", invites: {} };

test("login page and its error state", async ({ page }) => {
  await page.goto("/login");
  await axe(page, "login");
  await contrast(page, "login");
  await targets(page, "login");
  await ariaSnap(page, "login");
  await focusAudit(page, "login");
  await page.getByLabel("Email").fill("qa@example.com");
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("alert").waitFor();
  const focus = await activeDescription(page);
  save("note-login-error-focus.json", { focusAfterFailedSubmit: focus, errorHasFieldAssociation: await page.getByLabel("Password").getAttribute("aria-describedby") });
  await axe(page, "login-error");
});

test("seed job, guide editor, published job", async ({ page }) => {
  await login(page);
  if (process.env.A11Y_OUT !== undefined && process.env.A11Y_OUT !== "a11y") {
    // The fixed build refuses invites until a data-request contact is set.
    await page.goto("/dashboard/settings");
    await page.getByLabel("Contact for candidate data requests").fill("privacy@example.com");
    await page.getByRole("button", { name: "Save settings" }).click();
    await page.waitForLoadState("networkidle");
  }
  await page.goto("/dashboard");
  await axe(page, "dashboard-empty");
  await ariaSnap(page, "dashboard-empty");
  await focusAudit(page, "dashboard-empty");

  await page.goto("/dashboard/jobs/new");
  await axe(page, "jobs-new");
  await ariaSnap(page, "jobs-new");
  await focusAudit(page, "jobs-new");
  const mkJob = async (title: string) => {
    await page.goto("/dashboard/jobs/new");
    await page.getByLabel("Job title").fill(title);
    await page.getByLabel("Job description").fill(
      "We are hiring for this role. You will own delivery of customer-facing features, work with design and product, mentor colleagues and keep quality high. You need strong communication skills, experience with modern tooling and the judgement to prioritise. The team works remotely across three time zones and meets twice a week. Salary is competitive and there is a learning budget.",
    );
    await page.getByRole("button", { name: "Generate interview guide" }).click();
    await page.waitForURL(/\/dashboard\/jobs\/(?!new)[^/]+$/);
    return page.url().split("/").pop()!;
  };
  seed.draftJobId = await mkJob("Draft Job For Editor Tests");
  // Guide editor (draft) audit
  await axe(page, "job-draft-guide-editor");
  await ariaSnap(page, "job-draft-guide-editor");
  await contrast(page, "job-draft-guide-editor");
  await targets(page, "job-draft-guide-editor");

  seed.jobId = await mkJob("Senior Frontend Engineer");
  await page.evaluate(() => {
    (window as unknown as { __seenPublished: boolean }).__seenPublished = false;
    new MutationObserver(() => {
      if (document.body.innerText.includes("Published.")) (window as unknown as { __seenPublished: boolean }).__seenPublished = true;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.getByRole("button", { name: "Publish guide" }).focus();
  await page.getByRole("button", { name: "Publish guide" }).click();
  await expect(page.getByRole("button", { name: "Invite", exact: true })).toBeVisible(); // w5: invite lives in a dialog behind this button
  save("note-publish-focus.json", {
    focusAfterPublish: await activeDescription(page),
    statusMessageEverVisible: await page.evaluate(() => (window as unknown as { __seenPublished: boolean }).__seenPublished),
    statusMessageVisibleNow: await page.getByText("Published.").count(),
  });
  await axe(page, "job-published-no-candidates");
  await ariaSnap(page, "job-published-no-candidates");
  await focusAudit(page, "job-published-no-candidates", 25);
});

test("create invites and expire one", async ({ page }) => {
  await login(page);
  const names = ["main", "early", "offline", "layout", "lobby", "expired", "spare"];
  for (const n of names) {
    const link = await createInvite(page, seed.jobId, `Candidate ${n[0]!.toUpperCase()}${n.slice(1)}`, `${n}@example.com`);
    seed.invites[n] = { name: `Candidate ${n[0]!.toUpperCase()}${n.slice(1)}`, link };
  }
  // Voice-only links (wave 5: the default; "Allow typed answers" left unticked). Older builds simply ignore the option.
  const voiceOnly = ["voiceonly", "voiceonlyroom"];
  for (const n of voiceOnly) {
    const link = await createInvite(page, seed.jobId, `Candidate ${n[0]!.toUpperCase()}${n.slice(1)}`, `${n}@example.com`, undefined, false);
    seed.invites[n] = { name: `Candidate ${n[0]!.toUpperCase()}${n.slice(1)}`, link };
  }
  // Show the "link created" state once for axe.
  await axe(page, "job-invite-link-created");
  await ariaSnap(page, "job-invite-link-created");

  const db = createClient({ url: "file:./data/a11y.db" });
  await db.execute({ sql: "UPDATE candidates SET token_expires_at = ? WHERE name = 'Candidate Expired'", args: [Date.now() - 86_400_000] });
  db.close();
  writeSeed(seed);
  expect(Object.keys(seed.invites)).toHaveLength(names.length + voiceOnly.length);
});
