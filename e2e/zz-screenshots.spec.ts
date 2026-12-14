import path from "node:path";
import { AUTH_FILE, createInvite, ensureCompleted, joinText, sendAnswer, test, waitForTurn } from "./support";

test.use({ storageState: AUTH_FILE });

// Not an assertion suite: captures the screens named in the brief from the build under test,
// at the project's viewport (1440 desktop, 375 mobile), into screenshots/.
test("screenshots of dashboard, lobby, meeting room and review", async ({ page, anon }, info) => {
  const width = page.viewportSize()!.width;
  const shot = (p: typeof page, name: string) => p.screenshot({ path: path.join(__dirname, "..", "screenshots", `${name}-${width}.png`), fullPage: true });
  const done = await ensureCompleted(page, anon, info);

  await page.goto("/dashboard");
  await shot(page, "01-dashboard");
  await page.goto(`/dashboard/jobs/${done.jobId}`);
  await shot(page, "03-job-candidates");
  await page.goto(`/dashboard/candidates/${done.candidateId}`);
  await shot(page, "08-review");
  await page.goto("/dashboard/settings");
  await shot(page, "10-settings");
  await page.goto("/dashboard/audit");
  await shot(page, "11-audit");

  const link = await createInvite(page, done.jobId, { name: `Shot Person ${width}`, email: `shot${width}@example.com` });
  const ctx = await anon();
  const cand = await ctx.newPage();
  await cand.goto(link);
  await shot(cand, "04-lobby");
  await joinText(cand, link);
  await waitForTurn(cand);
  await sendAnswer(cand, "I have spent six years building React and TypeScript interfaces, most recently leading a design system used by 40 engineers.");
  await waitForTurn(cand);
  await cand.locator("#answer").fill("Typing my next answer here.");
  await shot(cand, "06-meeting-room");
  await cand.getByRole("button", { name: "End", exact: true }).click();
  await shot(cand, "06-meeting-room-end-dialog");
  await cand.getByRole("button", { name: "End interview now" }).click();
  await cand.getByRole("heading", { name: /^Thank you/ }).waitFor();
  await shot(cand, "07-closing");
});
