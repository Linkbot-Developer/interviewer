import fs from "node:fs";
import { chromium, type FullConfig } from "@playwright/test";
import { AUTH_FILE, EMAIL, PASSWORD, STATE_DIR } from "./support";

/**
 * Runs once after the server is up. Wipes the cache of earlier runs and signs the recruiter in a
 * single time, because the login limiter counts every attempt (8 per 10 minutes per address).
 */
export default async function globalSetup(config: FullConfig) {
  fs.rmSync(STATE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STATE_DIR, { recursive: true });

  const baseURL = config.projects[0]!.use.baseURL!;
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const ctx = await browser.newContext({ baseURL, extraHTTPHeaders: { "x-forwarded-for": "10.0.0.250" } });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/dashboard");
  // A production build refuses to create invites until a data-request contact is set.
  await page.goto("/dashboard/settings");
  await page.getByLabel("Contact for candidate data requests").fill("privacy@example.com");
  await page.getByRole("button", { name: "Save settings" }).click();
  await page.getByText("Settings saved").waitFor();
  await ctx.storageState({ path: AUTH_FILE });
  await browser.close();
}
