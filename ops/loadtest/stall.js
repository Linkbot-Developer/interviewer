// Does a recruiter page load stall unrelated requests? Probes /login (no DB) every 20 ms while dashboard pages load.
// Usage: node ops/loadtest/stall.js [--paths /dashboard,/dashboard/audit] [--k 4]
import { recruiterLogin, BASE, now, sleep } from "./lib.js";
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const paths = arg("paths", "/dashboard").split(","); const K = Number(arg("k", 4));
const cookie = await recruiterLogin();
async function probeWhile(fn) {
  const lat = []; let on = true;
  const prober = (async () => { while (on) { const t = now(); await (await fetch(`${BASE}/login`)).text(); lat.push(now() - t); await sleep(20); } })();
  const t0 = now(); await fn(); const wall = now() - t0; on = false; await prober;
  lat.sort((a, b) => a - b);
  return { wall: Math.round(wall), probes: lat.length, p50: Math.round(lat[Math.floor(lat.length / 2)] * 10) / 10, max: Math.round(lat[lat.length - 1] * 10) / 10 };
}
console.log("baseline (no recruiter load):", await probeWhile(() => sleep(2000)));
for (const p of paths) {
  const r = await probeWhile(async () => { for (let round = 0; round < 5; round++) await Promise.all(Array.from({ length: K }, async () => { const t = now(); await (await fetch(`${BASE}${p}`, { headers: { Cookie: cookie } })).text(); })); });
  console.log(`${p} x${K} concurrent x5 rounds, probing GET /login meanwhile:`, r);
}
