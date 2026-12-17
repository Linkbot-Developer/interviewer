// Login brute force: the limit across server instances and the recruiter's lock-out after an anonymous flood.
//   node tests/security/05-login-limiter.mjs
// Starts a second instance of the same build on port 3319 (aborts if it is in use) and at the end stops only a
// process that listens there and has data/appsec.db open. Run it last: it fills the shared login budget on :3312 for 10 minutes.
import { spawn } from "node:child_process";
import path from "node:path";
import { EMAIL, PASSWORD, check, finish, login, resetLimits } from "./lib/http.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const env = {
  ...process.env,
  RECRUITER_EMAIL: EMAIL,
  RECRUITER_PASSWORD_HASH: "f60a6590ee6e4a910ef75a02dd1d09fb:0e3dd6a275e785466c15d997576a775b4cb3d31366abd32934bcdea7a60587843907749eb4c771de82fb3774c070a3a6776bbac83e77c3eedc16e4e231155bbb",
  SESSION_SECRET: "mission-test-secret-not-for-production-0001",
  DATABASE_URL: "file:./data/appsec.db",
  NEXT_DIST_DIR: process.env.NEXT_DIST_DIR || ".next-wave8", ALLOW_DEMO_MODE: "true", APP_URL: "http://localhost:3319",
};
import { execSync } from "node:child_process";
const PORT = 3319;
const listeners = () => execSync(`lsof -tiTCP:${PORT} -sTCP:LISTEN || true`).toString().split("\n").filter(Boolean);
if (listeners().length) { console.error(`port ${PORT} is already in use; not starting a second instance`); process.exit(2); }
const second = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(PORT)], { cwd: root, env, stdio: "ignore" });
const B2 = `http://localhost:${PORT}`;
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { up = (await fetch(`${B2}/api/health`)).status === 200; } catch { /* not listening yet */ }
    if (!up) await new Promise((r) => setTimeout(r, 500));
  }
  if (!up) throw new Error("second instance did not start on " + PORT);
  await resetLimits();
  // 1. limiter state shared across instances
  let blockedA = 0, blockedB = 0;
  for (let i = 0; i < 20; i++) if ((await login(EMAIL, "bad-" + i)).text.includes("Too many attempts")) blockedA++;
  for (let i = 0; i < 15; i++) if ((await login(EMAIL, "bad-" + i, {}, B2)).text.includes("Too many attempts")) blockedB++;
  check("L2", "the login limit holds across server instances (20 attempts on A then 15 on B; overall cap 30 / 10 min)", blockedB >= 5,
    `instance A blocked ${blockedA}/20; instance B blocked ${blockedB}/15 (35 total attempts, cap 30)`);

  // 2. lock-out: a browser that has signed in before carries rec_device and has its own budget
  await resetLimits();
  const first = await login(EMAIL, PASSWORD);
  const device = first.setCookies.find((c) => c.startsWith("rec_device="))?.split(";")[0];
  await resetLimits();
  for (let i = 0; i < 40; i++) await login(EMAIL, "flood-" + i); // anonymous flood: uses up the shared 30 / 10 min budget
  const withDevice = await login(EMAIL, PASSWORD, device ? { Cookie: device } : {});
  check("L3d", "after an anonymous flood, the recruiter's browser (which holds rec_device) can still sign in", Boolean(device) && Boolean(withDevice.cookie),
    withDevice.cookie ? "signed in with rec_device" : "blocked: " + (withDevice.text.match(/Too many attempts[^<&]*/)?.[0] ?? withDevice.status));
  const legit = await login(EMAIL, PASSWORD);
  check("L3", "after the same flood, a browser WITHOUT rec_device (new browser, cleared cookies, private window) can still sign in", Boolean(legit.cookie),
    legit.cookie ? "signed in" : "blocked: " + (legit.text.match(/Too many attempts[^<&]*/)?.[0] ?? legit.status));
} finally {
  // Stops only the process that listens on PORT and has this suite's database open.
  second.kill();
  for (const pid of listeners()) {
    const files = execSync(`lsof -p ${pid} 2>/dev/null || true`).toString();
    if (files.includes("data/appsec.db")) process.kill(Number(pid));
    else console.error(`leaving pid ${pid} alone: it does not have appsec.db open`);
  }
}
finish();
