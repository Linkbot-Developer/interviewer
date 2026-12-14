// Fires K simultaneous GETs of the candidate lobby page (one fresh invite each) and reports error causes.
// Usage: node ops/loadtest/burst.js --k 150 [--rounds 3]
import { Recorder, createJob, JOB_FIELDS, recruiterLogin, setupJobAndInvites, BASE, now } from "./lib.js";
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const K = Number(arg("k", 150)), ROUNDS = Number(arg("rounds", 3));
const cookie = await recruiterLogin();
for (let r = 1; r <= ROUNDS; r++) {
  const { tokens } = await setupJobAndInvites(cookie, K, null, `burst${r}`);
  const codes = {}; const lat = [];
  const t0 = now();
  await Promise.all(tokens.map(async (tok) => {
    const t = now();
    try { const res = await fetch(`${BASE}/i/${tok}`); await res.text(); codes[`HTTP ${res.status}`] = (codes[`HTTP ${res.status}`] || 0) + 1; lat.push(now() - t); }
    catch (e) { const c = String(e.cause?.code || e.cause?.message || e.message); codes[c] = (codes[c] || 0) + 1; }
  }));
  lat.sort((a, b) => a - b);
  console.log(`round ${r}: ${K} simultaneous GET /i/[token] -> ${JSON.stringify(codes)} wall=${Math.round(now() - t0)}ms ok-p50=${Math.round(lat[Math.floor(lat.length / 2)])}ms ok-max=${Math.round(lat[lat.length - 1])}ms`);
}
