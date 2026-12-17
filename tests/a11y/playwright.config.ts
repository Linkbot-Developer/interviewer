import { defineConfig } from "@playwright/test";

// Accessibility audit harness. Runs against a production server you start yourself:
//   RECRUITER_EMAIL=qa@example.com RECRUITER_PASSWORD_HASH=... SESSION_SECRET=... \
//   DATABASE_URL=file:./data/a11y.db node_modules/.bin/next start -p 3313
// then: node_modules/.bin/playwright test -c tests/a11y/playwright.config.ts
// The database must be fresh (delete data/a11y.db first) because 01-seed creates the job and invites.
export default defineConfig({
  testDir: ".",
  testMatch: /\d\d-.*\.spec\.ts/,
  outputDir: `../../.mission/prod-ready/artifacts/${process.env.A11Y_OUT ?? "a11y"}/.pw-results`,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL: process.env.A11Y_BASE_URL ?? "http://localhost:3313",
    channel: "chrome", // system Chrome, no browser download
    headless: true,
    viewport: { width: 1280, height: 800 },
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
    // The candidate room is voice only: Chrome's fake camera and microphone, with no permission prompt.
    // lib.ts `fresh` adds e2e/fake-speech.ts in place of speech recognition.
    launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  },
});
