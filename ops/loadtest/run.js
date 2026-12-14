// Load driver: N candidates run full text interviews concurrently against the production build.
// Usage: node ops/loadtest/run.js --n 50 [--think 1000-3000] [--early 0.1] [--hb 10000] [--tag a1]
//   --think  per-answer thinking time in ms, "min-max" (default 1000-3000; use 0-0 for a burst profile)
//   --early  fraction of candidates that end the interview early through /end
//   --ramp   spread candidate arrivals evenly over this many ms (default 0 = all at once)
//   --no-recruiter  do not poll the recruiter dashboard during the run (for attribution)
//   --hb     heartbeat interval in ms (the real client uses 10000)
import { writeFileSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  ANSWERS, ART_DIR, LOG_FILE, ROOT, Recorder, cookieFromSetCookie, get, now, post, recruiterLogin, rng, serverPid,
  setupJobAndInvites, sleep, sqlRows, startInterview, startSampler, turn,
} from "./lib.js";
import { checkJob } from "./check.js";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const N = Number(arg("n", 10));
const [thinkMin, thinkMax] = arg("think", "1000-3000").split("-").map(Number);
const EARLY = Number(arg("early", 0.1));
const HB = Number(arg("hb", 10000));
const RAMP = Number(arg("ramp", 0));
const NO_RECRUITER = process.argv.includes("--no-recruiter");
const TAG = arg("tag", `n${N}`);
const rand = rng(N * 7919);

const rec = new Recorder();
const outcomes = { completed: 0, early: 0, failed: 0, failures: [] };

async function candidate(i, token) {
  if (RAMP) await sleep((i * RAMP) / N);
  const jitter = () => (thinkMax ? thinkMin + rand() * (thinkMax - thinkMin) : 0);
  const early = rand() < EARLY;
  let t = now();
  const lobby = await get(`/i/${token}`, null, rec, "GET /i/[token] (lobby page)");
  if (lobby.status !== 200) return fail(i, `lobby ${lobby.status}`);

  t = now();
  const res = await startInterview(token, "text");
  await res.text();
  rec.add("POST /api/interview/start", now() - t, res.status, res.status === 200);
  const cookie = cookieFromSetCookie(res, "iv_session");
  if (res.status !== 200 || !cookie) return fail(i, `start ${res.status}`);

  let alive = true;
  const hb = setInterval(() => { if (alive) post("/api/interview/heartbeat", cookie, undefined, rec, "POST /api/interview/heartbeat"); }, HB);
  let evCount = 0;
  const fireEvent = () => post("/api/interview/events", cookie, { type: evCount++ % 2 ? "paste" : "tab_blur", detail: "load" }, rec, "POST /api/interview/events");

  try {
    const st = await get("/api/interview/state", cookie, rec, "GET /api/interview/state");
    if (st.status !== 200) return fail(i, `state ${st.status}`);

    let r = await turn(cookie, { kind: "continue" }, rec); // kickoff greeting
    if (!r.ok) return fail(i, `kickoff ${r.status} ${r.errEvent?.message ?? r.streamError ?? ""}`);
    let answers = 0;
    while (!r.end.state.done) {
      if (answers >= 60) return fail(i, "no end after 60 answers");
      if (early && answers >= 3) break;
      await sleep(jitter());
      if (answers === 1 || answers === 4) fireEvent();
      r = await turn(cookie, { kind: "answer", text: ANSWERS[answers % ANSWERS.length], source: "text", durationMs: 0 }, rec);
      if (!r.ok) return fail(i, `answer#${answers + 1} ${r.status} ${r.events?.[0]?.error ?? r.errEvent?.message ?? r.streamError ?? ""}`);
      answers += 1;
    }
    const e = await post("/api/interview/end", cookie, undefined, rec, "POST /api/interview/end");
    if (e.status !== 200) return fail(i, `end ${e.status}`);
    early ? outcomes.early++ : outcomes.completed++;
  } finally {
    alive = false;
    clearInterval(hb);
  }
}

function fail(i, why) { outcomes.failed++; outcomes.failures.push({ candidate: i, why }); }

async function main() {
  const logFile = LOG_FILE;
  const logOffset = statSync(logFile).size;
  const setupRec = rec; // setup calls are part of the table too
  const cookie = await recruiterLogin(setupRec);
  const { jobId, tokens } = await setupJobAndInvites(cookie, N, setupRec, TAG);
  console.log(`job ${jobId}: ${N} invites created`);

  const pid = serverPid();
  const sampler = startSampler(pid, 1000);
  // a recruiter keeps the dashboard open and refreshes every 5 s (these pages sweep stale interviews)
  let recruiterOn = !NO_RECRUITER;
  const recruiterLoop = (async () => {
    while (recruiterOn) {
      await get("/dashboard", cookie, rec, "GET /dashboard (recruiter, sweepStale+purge)");
      await get(`/dashboard/jobs/${jobId}`, cookie, rec, "GET /dashboard/jobs/[id] (recruiter, sweepStale)");
      await sleep(5000);
    }
  })();

  const t0 = now();
  await Promise.all(tokens.map((tok, i) => candidate(i, tok).catch((e) => fail(i, `exception ${e.message}`))));
  const wallMs = now() - t0;

  // wait for background report generation (runs in after() on the server)
  const deadline = Date.now() + 90_000;
  let reports = 0;
  while (Date.now() < deadline) {
    reports = sqlRows(`select count(*) n from reports r join candidates c on c.id=r.candidate_id where c.job_id='${jobId}'`)[0].n;
    if (reports >= outcomes.completed + outcomes.early) break;
    await sleep(500);
  }
  recruiterOn = false;
  await recruiterLoop;
  const resources = sampler.stop();
  const check = checkJob(jobId, logOffset, N);

  const out = {
    command: `node ops/loadtest/run.js ${process.argv.slice(2).join(" ")}`,
    n: N, think: [thinkMin, thinkMax], earlyFraction: EARLY, heartbeatMs: HB, rampMs: RAMP, recruiterPolling: !NO_RECRUITER,
    wallSeconds: Math.round(wallMs / 100) / 10, outcomes, endpoints: rec.summary(),
    rss: resources.rss, cpu: resources.cpu, rssSeries: resources.samples.map((s) => [s.t, s.rssMb]), check,
  };
  mkdirSync(ART_DIR, { recursive: true });
  writeFileSync(path.join(ART_DIR, `sre-load-${TAG}.json`), JSON.stringify(out, null, 2));
  print(out);
}

function print(o) {
  console.log(`\nN=${o.n} wall=${o.wallSeconds}s completed=${o.outcomes.completed} early=${o.outcomes.early} failed=${o.outcomes.failed}`);
  console.log(`server RSS MB start/peak/end = ${o.rss.start}/${o.rss.peak}/${o.rss.end}  cpu avg/peak = ${o.cpu.avg}/${o.cpu.peak}%`);
  console.log("endpoint".padEnd(58), "count".padStart(6), "p50".padStart(8), "p95".padStart(8), "p99".padStart(8), "max".padStart(8), "err".padStart(5));
  for (const [k, v] of Object.entries(o.endpoints)) console.log(k.padEnd(58), String(v.count).padStart(6), String(v.p50).padStart(8), String(v.p95).padStart(8), String(v.p99).padStart(8), String(v.max).padStart(8), String(v.errors).padStart(5));
  if (o.outcomes.failures.length) console.log("failures:", o.outcomes.failures.slice(0, 10));
  console.log("check:", JSON.stringify({ ...o.check, serverLogErrorLines: o.check.serverLogErrorLines.slice(0, 5) }, null, 1));
}

main().catch((e) => { console.error(e); process.exit(1); });
