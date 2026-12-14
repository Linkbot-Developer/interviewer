import { expect, test } from "@playwright/test";

// Runs last, in its own project (see playwright.config.ts): once the limiter works this test
// locks the shared address for ten minutes, which must not affect any other test's login.

test("password guessing is bounded even when the x-forwarded-for header changes on every attempt", async ({ browser, baseURL }) => {
  const outcomes: string[] = [];
  for (let i = 0; i < 45; i++) {
    // A client controls this header; a real attacker simply sends a different value each time.
    const ctx = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { "x-forwarded-for": `198.51.100.${i + 1}` } });
    const page = await ctx.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").fill("qa@example.com");
    await page.getByLabel("Password").fill(`wrong-password-${i}`);
    await page.getByRole("button", { name: "Sign in" }).click();
    // The login error is a Note (role=alert) in #login-error, above the form fields, not a p inside the form.
    const message = await page.locator("#login-error").innerText();
    outcomes.push(message.startsWith("Too many") ? "locked" : "wrong");
    await ctx.close();
    if (outcomes.at(-1) === "locked") break;
  }
  expect(outcomes, `${outcomes.length} wrong passwords in a row, each from a "different" address, and none was refused`).toContain("locked");
});
