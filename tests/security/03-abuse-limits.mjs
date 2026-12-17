// Attack list item 4: body-size limits, request-rate limits, login CPU abuse.
//   node tests/security/03-abuse-limits.mjs      (server on :3312; reads the server's RSS with `ps`)
import { execSync } from "node:child_process";
import { BASE, EMAIL, check, finish, fixture, login, raw, resetLimits, startInterview } from "./lib/http.mjs";

await resetLimits();
const pid = execSync("lsof -tiTCP:3312 -sTCP:LISTEN").toString().trim().split("\n")[0];
const rssMb = () => Math.round(Number(execSync(`ps -o rss= -p ${pid}`).toString()) / 1024);
const J = { "Content-Type": "application/json" };

// A streamed body of `mb` megabytes that looks like the start of a JSON string value.
function bigBody(mb) {
  const chunk = Buffer.alloc(1024 * 1024, 0x61);
  let sent = 0;
  return new ReadableStream({
    pull(c) {
      if (sent === 0) c.enqueue(Buffer.from('{"token":"'));
      if (sent < mb) { c.enqueue(chunk); sent++; } else { c.enqueue(Buffer.from('"}')); c.close(); }
    },
  });
}
async function bigPost(path, mb, headers = {}) {
  const before = rssMb();
  const t0 = Date.now();
  const res = await fetch(BASE + path, { method: "POST", headers: { ...J, ...headers }, body: bigBody(mb), duplex: "half" });
  const text = await res.text();
  return { status: res.status, ms: Date.now() - t0, rssBefore: before, rssAfter: rssMb(), text: text.slice(0, 80) };
}

// ---- body size -------------------------------------------------------------------
// Criterion: a body is refused (4xx) without being buffered. Measured as server RSS: pre-fix one 150 MB POST
// added ~745 MB. Fixed means: refused, and memory does not grow with the body (second and third post add < 60 MB each,
// three 150 MB posts add < 300 MB in total).
async function bodyTest(id, title, path, headers = {}) {
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push(await bigPost(path, 150, headers));
  const start = runs[0].rssBefore, end = runs[2].rssAfter;
  const refused = runs.every((r) => r.status >= 400 && r.status < 500);
  const growth2 = runs.slice(1).map((r) => r.rssAfter - r.rssBefore);
  check(id, title, refused && growth2.every((g) => g < 60) && end - start < 300,
    `statuses ${runs.map((r) => r.status)}; ${runs.map((r) => r.ms + " ms").join(", ")}; server RSS ${start} -> ${end} MB over three 150 MB posts (pre-fix: +745 MB for one)`);
}
await bodyTest("B1", "an unauthenticated 150 MB POST to /api/interview/start is refused and not buffered", "/api/interview/start");

const f = await fixture();
const S = await startInterview(await f.invite("Big Body", "big@example.com"));
await bodyTest("B2", "a 150 MB POST to /api/interview/turn (candidate session) is refused and not buffered", "/api/interview/turn", { Cookie: S.cookie });
{
  // ---- request rate -----------------------------------------------------------
  const tLegit = await f.invite("Legit Candidate", "legit@example.com"); // a real candidate with a real link, created before the flood
  const codes = {};
  for (let i = 0; i < 20; i++) {
    const rs = await Promise.all(Array.from({ length: 25 }, () => raw("/api/interview/heartbeat", { method: "POST", headers: { Cookie: S.cookie } })));
    for (const x of rs) codes[x.status] = (codes[x.status] ?? 0) + 1;
  }
  check("B3", "500 heartbeat calls in a few seconds are rate-limited (some 429)", Boolean(codes[429]), JSON.stringify(codes));

  const bad = {};
  for (let i = 0; i < 14; i++) { // wave 3: only FAILED attempts count, cap 300 / 10 min without a trusted proxy, so send 350
    const rs = await Promise.all(Array.from({ length: 25 }, () => raw("/api/interview/start", { method: "POST", headers: J, body: JSON.stringify({ token: "Z".repeat(43), consent: true, mode: "voice" }) })));
    for (const x of rs) bad[x.status] = (bad[x.status] ?? 0) + 1;
  }
  check("B4", "350 unauthenticated start attempts with random tokens are rate-limited (cap 300 failures per 10 min: expect 50 x 429)", bad[429] === 50 && bad[410] === 300, JSON.stringify(bad));
  const real = await startInterview(tLegit);
  check("B6", "after that flood a real candidate with a valid link can still start their interview (the flood is not a lock-out lever)", real.status === 200, `legit start -> ${real.status} ${real.text.slice(0, 80)} (no X-Forwarded-For trusted: all callers share one bucket)`);
}

// ---- login CPU abuse: scryptSync blocks the event loop ---------------------------
{
  await resetLimits();
  const lat = async () => { const t = Date.now(); await raw("/api/interview/state"); return Date.now() - t; };
  const base = []; for (let i = 0; i < 10; i++) base.push(await lat());
  const flood = Array.from({ length: 40 }, (_, i) => login(EMAIL, "flood-" + i, { "x-forwarded-for": `10.9.${i}.1` }).catch(() => null));
  await new Promise((r) => setTimeout(r, 50));
  const during = []; for (let i = 0; i < 10; i++) during.push(await lat());
  await Promise.all(flood);
  const avg = (a) => Math.round(a.reduce((x, y) => x + y, 0) / a.length);
  check("B5", "40 concurrent bad logins do not stall unrelated requests more than 5x", avg(during) <= Math.max(5 * avg(base), 100),
    `unrelated GET latency ${avg(base)} ms idle -> ${avg(during)} ms (max ${Math.max(...during)} ms) during the flood; pre-fix: 1 ms -> 102 ms avg, max 803 ms; scrypt is now async and the overall cap stops the flood`);
}

finish();
