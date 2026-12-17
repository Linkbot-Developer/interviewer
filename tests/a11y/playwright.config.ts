// Playwright config for the accessibility audit. Start the server with tests/a11y/start-server.sh, then run
// node_modules/.bin/playwright test -c tests/a11y/playwright.config.ts
import { defineConfig } from "@playwright/test";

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
    channel: "chrome",
    headless: true,
    viewport: { width: 1280, height: 800 },
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
    launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  },
});
