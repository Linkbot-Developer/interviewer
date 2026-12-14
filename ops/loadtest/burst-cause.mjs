// Wave 3, item 1 (M2): why do some of K simultaneous connections fail?
// Fires K requests at once (or spread over --spread ms) at --url and records, for each run:
//   - the client error codes,
//   - `netstat -Lan` listen-queue samples (qlen/incqlen/maxqlen) for the target port, every 10 ms,
//   - the change in every `netstat -s -p tcp` counter.
// A control server (plain node:http, "ok") on the same machine shows what the kernel alone does.
// Usage: node ops/loadtest/burst-cause.mjs --url http://localhost:3314/api/health --k 150 --spread 0 --runs 3 [--label next-health]
//        node ops/loadtest/burst-cause.mjs --control 3317 [--backlog 511]      (starts the control server and tests it)
import http from "node:http";
import { execFileSync, execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { ART_DIR, sleep, now, recruiterLogin, setupJobAndInvites } from "./lib.js";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const K = Number(arg("k", 150)), SPREAD = Number(arg("spread", 0)), RUNS = Number(arg("runs", 3));
let url = arg("url", "http://localhost:3314/api/health");
const control = arg("control", null); // client mode against a control server started separately with --serve (a server inside the client process would share its event loop)
const serve = arg("serve", null);
let label = arg("label", control ? `control-backlog${arg("backlog", "default")}-work${arg("work", 0)}ms` : "next");
if (serve) {
  const WORK = Number(arg("work", 0)); // ms of synchronous work per request, to mimic a page that costs CPU
  const srv = http.createServer((q, r) => { if (WORK) { const e = performance.now() + WORK; while (performance.now() < e); } r.end("ok"); });
  const backlog = arg("backlog", null);
  await new Promise((ok) => (backlog ? srv.listen(Number(serve), "::", Number(backlog), ok) : srv.listen(Number(serve), ok)));
  console.log(`control server on ${serve}, backlog ${backlog ?? "default"}, work ${WORK} ms`);
  await new Promise(() => {}); // serve until killed
}
if (control) url = `http://localhost:${control}/`;
const port = new URL(url).port;
// --lobby: one fresh invite per request, GET /i/<token> (the page a candidate opens; what wave 2 burst.js did).
let lobbyTokens = null;
const urlFor = (i) => (lobbyTokens ? `${new URL(url).origin}/i/${lobbyTokens[i]}` : url);

const counters = () => {
  const out = {};
  for (const l of execFileSync("netstat", ["-s", "-p", "tcp"], { encoding: "utf8" }).split("\n")) {
    const m = l.match(/^\s*(\d+) (.+?)\s*$/);
    if (m) out[m[2]] = Number(m[1]);
  }
  return out;
};
const diff = (a, b) => Object.fromEntries(Object.entries(b).filter(([k, v]) => v !== a[k]).map(([k, v]) => [k, v - (a[k] ?? 0)]));

for (let run = 1; run <= RUNS; run++) {
  if (process.argv.includes("--lobby")) lobbyTokens = (await setupJobAndInvites(await recruiterLogin(), K, null, `bc${Date.now() % 100000}`)).tokens;
  await sleep(1500); // let TIME_WAIT / queue settle
  const before = counters();
  const peaks = { qlen: 0, incqlen: 0, maxqlen: null };
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    execFile("netstat", ["-Lan"], (err, stdout) => {
      for (const l of (stdout || "").split("\n")) {
        const m = l.match(new RegExp(`^(\\d+)/(\\d+)/(\\d+)\\s+\\*\\.${port}\\b`)) || l.match(new RegExp(`^(\\d+)/(\\d+)/(\\d+)\\s+\\S*\\.${port}\\b`));
        if (m) { peaks.qlen = Math.max(peaks.qlen, +m[1]); peaks.incqlen = Math.max(peaks.incqlen, +m[2]); peaks.maxqlen = +m[3]; }
      }
    });
  };
  const sampler = setInterval(sample, 10);
  const codes = {}; const lat = [];
  const t0 = now();
  await Promise.all(
    Array.from({ length: K }, async (_, i) => {
      if (SPREAD) await sleep((i / K) * SPREAD);
      const t = now();
      try {
        const ctl = new AbortController();
        const res = await fetch(urlFor(i), { signal: ctl.signal, headers: { Connection: "close" } });
        await res.text();
        codes[`HTTP ${res.status}`] = (codes[`HTTP ${res.status}`] || 0) + 1;
        lat.push(now() - t);
      } catch (e) {
        const c = String(e.cause?.code || e.cause?.message || e.message);
        codes[c] = (codes[c] || 0) + 1;
      }
    }),
  );
  const wall = Math.round(now() - t0);
  sampling = false; clearInterval(sampler);
  const after = counters();
  lat.sort((a, b) => a - b);
  const rec = { label, url, k: K, spreadMs: SPREAD, run, codes, wallMs: wall, okP50: Math.round(lat[Math.floor(lat.length / 2)] || 0), okMax: Math.round(lat[lat.length - 1] || 0), listenQueue: peaks, tcpCounterDelta: diff(before, after) };
  console.log(JSON.stringify(rec));
  appendFileSync(path.join(ART_DIR, "sre-burst-cause.jsonl"), JSON.stringify(rec) + "\n");
}
if (control) process.exit(0);
