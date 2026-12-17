import { defineConfig } from "@playwright/test";

// Everything below is test-only data from the mission brief (rule 3). The server is the
// production build (`next start`), on its own port, with a database file that is deleted
// before every run so each run starts from nothing.
const PORT = 3311;
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts/,
  outputDir: "./e2e/.results",
  globalSetup: "./e2e/global-setup.ts",
  // One worker: the journeys share one SQLite file and one server, and some build on data an
  // earlier journey created (cached on disk by e2e/world.ts), so order must be stable.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 150_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "e2e/.report" }], ["json", { outputFile: "e2e/.results.json" }]],
  use: {
    baseURL: BASE_URL,
    // System Chrome: no browser download needed.
    channel: "chrome",
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
    // The candidate room is voice only: Chrome's fake camera and microphone, with no permission prompt.
    // e2e/fake-speech.ts stands in for speech recognition.
    launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  },
  projects: [
    { name: "desktop", testIgnore: /limiter\.spec\.ts/, use: { viewport: { width: 1440, height: 900 } } },
    { name: "mobile", testIgnore: /limiter\.spec\.ts/, use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
    // Last on purpose: a working limiter blocks the shared address for ten minutes.
    { name: "security", testMatch: /limiter\.spec\.ts/, use: { viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: "rm -f data/qa.db data/qa.db-shm data/qa.db-wal && ./node_modules/.bin/next start -p " + PORT,
    url: `${BASE_URL}/login`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      RECRUITER_EMAIL: "qa@example.com",
      RECRUITER_PASSWORD_HASH:
        "f60a6590ee6e4a910ef75a02dd1d09fb:0e3dd6a275e785466c15d997576a775b4cb3d31366abd32934bcdea7a60587843907749eb4c771de82fb3774c070a3a6776bbac83e77c3eedc16e4e231155bbb",
      SESSION_SECRET: "mission-test-secret-not-for-production-0001",
      DATABASE_URL: "file:./data/qa.db",
      // Newer source switches interviews off without a model key unless demo mode is allowed;
      // the pre-fix build ignores this variable. The suite tests the scripted (demo) interviewer.
      ALLOW_DEMO_MODE: "true",
      // Build under test and the public address a production build needs for invite links.
      NEXT_DIST_DIR: process.env.NEXT_DIST_DIR ?? ".next",
      APP_URL: BASE_URL,
      // Never inherit a model key from the developer's shell: the suite tests demo mode.
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: "",
      ANTHROPIC_PROFILE: "",
      AI_GATEWAY_API_KEY: "",
      // `vercel env pull` writes this token into .env.local, and the app counts it as a gateway key (src/lib/env.ts hasGateway).
      VERCEL_OIDC_TOKEN: "",
      // Nor the hosted avatar's key: the suite uses the local avatar, and a hosted session costs money.
      HOSTED_AVATAR_API_KEY: "",
      // Nor a speech key, outside the recording journey: candidates answer through e2e/fake-speech.ts, and the fake microphone's
      // tone must never reach a paid transcription service.
      ...(process.env.RECORDING_E2E ? {} : { ELEVENLABS_API_KEY: "" }),
      // The recording journey (e2e/recording.spec.ts) only: legal sign-off for the test server and files on disk.
      // RECORDING_E2E=r2 uses the R2 bucket named by R2_* in the environment (its CORS rule must allow http://localhost:3311).
      ...(process.env.RECORDING_E2E
        ? process.env.RECORDING_E2E === "r2"
          ? { RECORDING_APPROVED_AT: "2026-12-16", RECORDING_STORE: "r2", R2_ENDPOINT: process.env.R2_ENDPOINT ?? "", R2_BUCKET: process.env.R2_BUCKET ?? "", R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID ?? "", R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY ?? "" }
          : { RECORDING_APPROVED_AT: "2026-12-16", RECORDING_STORE: "disk", RECORDING_DIR: "./data/qa-recordings" }
        : {}),
    },
  },
});
