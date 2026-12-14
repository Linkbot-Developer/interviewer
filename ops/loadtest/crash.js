// Failure-behaviour scenarios. Run with the LLM stub (see llm-stub.js) so turns and reports take realistic time:
//   ANTHROPIC_API_KEY=stub ANTHROPIC_BASE_URL=http://127.0.0.1:3315 node ops/loadtest/crash.js --scenario midturn
// Scenarios:
//   midturn  N interviews in flight, kill -9 the server during model streaming, restart, clients resume like the real UI
//   report   N interviews ended, kill -9 while their reports are being generated, restart, wait, see what exists
//   sigterm  N interviews streaming + M reports pending, SIGTERM, measure exit time and what completed
// The server is started and stopped through ops/loadtest/start-server.sh (PID in ops/loadtest/.server.pid).
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  ANSWERS, ART_DIR, BASE, LOG_FILE, ROOT, cookieFromSetCookie, get, now, post, recruiterLogin, setupJobAndInvites, sleep, sqlRows, startInterview, turn,
} from "./lib.js";
import { checkJob } from "./check.js";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SCENARIO = arg("scenario", "midturn");
const N = Number(arg("n", 20));
const KILL_AT = Number(arg("kill-at", 12000));
const REPORT_MS = Number(arg("report-ms", 15000));
const PIDFILE = path.join(ROOT, "ops/loadtest/.server.pid");
const LOG = LOG_FILE;
const pid = () => Number(readFileSync(PIDFILE, "utf8").trim());
const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
const stub = (qs) => fetch(`http://127.0.0.1:3315/__mode?${qs}`).then((r) => r.json());

async function bootServer() {
  const t0 = now();
  spawn("sh", [path.join(ROOT, "ops/loadtest/start-server.sh")], { detached: true, stdio: "ignore", env: process.env }).unref();
  for (;;) {
    await sleep(100);
    try { const r = await fetch(`${BASE}/login`); if (r.status === 200) break; } catch { /* not up yet */ }
  }
  return Math.round(now() - t0);
}

// A candidate that behaves like the real client (room.tsx): after a broken request it heartbeats until the server is back,
// reads /state, then re-sends an unsaved answer or asks the server to `continue`.
async function runner(i, token, stats, stopAt = Infinity) {
  const s = (stats[i] = { disrupted: 0, resentAnswers: 0, answersAcked: 0, answersInDoubt: 0, finished: false, endedBy: null, error: null });
  const res = await startInterview(token, "text");
  await res.text();
  const ck = cookieFromSetCookie(res, "iv_session");
  if (!ck) { s.error = `start ${res.status}`; return; }
  let pending = { kind: "continue" };
  let idx = 0;
  let answersSent = 0;
  while (answersSent <= stopAt) {
    const r = await turn(ck, pending);
    if (r.ok) {
      if (s.firstConflictAt && !s.recoveredAfterMs) { s.recoveredAfterMs = Date.now() - s.firstConflictAt; s.conflictRun = 0; }
      if (pending.kind === "answer") s.answersAcked++;
      if (r.end.state.done) { s.finished = true; s.endedBy = "server"; break; }
      if (answersSent >= stopAt) break;
      pending = { kind: "answer", text: ANSWERS[idx++ % ANSWERS.length], source: "text" };
      answersSent++;
      await sleep(300);
      continue;
    }
    if (r.status === 409) {
      // Same as room.tsx: wait min(8 s, 0.8 s x n) and ask the server where the interview stands; after 12 conflicts the UI goes offline.
      s.conflicts = (s.conflicts || 0) + 1;
      s.firstConflictAt ??= Date.now();
      s.conflictMessages ??= {};
      const msg = r.events[0]?.error || "?";
      s.conflictMessages[msg] = (s.conflictMessages[msg] || 0) + 1;
      await sleep(Math.min(8000, 800 * (s.conflictRun = (s.conflictRun || 0) + 1)));
      if (s.conflictRun > 12) { s.wentOffline = (s.wentOffline || 0) + 1; s.conflictRun = 0; }
      if (pending.kind === "answer") pending = { kind: "continue" };
      if (Date.now() - s.firstConflictAt > 400_000) { s.error = "still 409 after 400 s"; return; }
      continue;
    }
    if (r.status === 401 || r.status === 400) { s.error = `HTTP ${r.status}`; return; }
    // disrupted. Headers received (status 200) means the server has the answer, so the client falls back to `continue`.
    s.disrupted++;
    if (pending.kind === "answer" && r.status === 200) { s.answersInDoubt++; pending = { kind: "continue" }; }
    let st = null;
    const give = Date.now() + 120_000;
    while (Date.now() < give) {
      await sleep(1000);
      const hb = await post("/api/interview/heartbeat", ck);
      if (hb.status === 401) { s.error = "401 after restart"; return; }
      if (hb.status === 200) { const g = await get("/api/interview/state", ck); if (g.status === 200) { st = JSON.parse(g.text); break; } }
    }
    if (!st) { s.error = "server never came back"; return; }
    if (st.status !== "started") { s.endedBy = st.endedReason; s.finished = true; return; }
    const last = st.turns[st.turns.length - 1];
    if (pending.kind === "answer" && last?.role === "interviewer") s.resentAnswers++;
    else {
      if (pending.kind === "answer") s.answersInDoubt++;
      pending = { kind: "continue" };
    }
  }
  if (stopAt !== Infinity && answersSent >= stopAt) {
    const e = await post("/api/interview/end", ck);
    s.endedBy = "candidate"; s.endStatus = e.status; s.finished = true;
  }
}

const out = { scenario: SCENARIO, n: N };
const cookie = await recruiterLogin();
const logOffset = readFileSync(LOG).length;

if (SCENARIO === "midturn") {
  await stub("first=1200&chunk=150&chunks=8&report=valid&reportMs=0&reply=ok");
  const { jobId, tokens } = await setupJobAndInvites(cookie, N, null, "crashmid");
  const stats = {};
  const t0 = now();
  const runs = tokens.map((t, i) => runner(i, t, stats));
  await sleep(KILL_AT);
  const before = sqlRows(`select count(*) n from turns t join candidates c on c.id=t.candidate_id where c.job_id='${jobId}'`)[0].n;
  const victim = pid();
  const tKill = now();
  process.kill(victim, "SIGKILL");
  while (alive(victim)) await sleep(20);
  const rowsAtKill = sqlRows(`select role, count(*) n from turns t join candidates c on c.id=t.candidate_id where c.job_id='${jobId}' group by role`);
  await sleep(3000); // simulated detection + restart latency
  const boot = await bootServer();
  out.kill = { atMsAfterStart: Math.round(tKill - t0), turnsInDbAtKill: before, byRoleAfterKill: rowsAtKill, downtimeMsIncludingSimulatedDetection: Math.round(now() - tKill), bootMs: boot };
  await Promise.all(runs);
  await sleep(4000); // let reports finish
  const clients = Object.values(stats);
  const dbRows = sqlRows(`select c.id, c.name, c.status, c.ended_reason, (select count(*) from turns t where t.candidate_id=c.id and t.role='candidate') ans, (select count(*) from turns t where t.candidate_id=c.id and t.role='interviewer') rep, (select count(*) from integrity_events e where e.candidate_id=c.id and e.type='connection_lost') lost, c.paused_ms from candidates c where c.job_id='${jobId}'`);
  const acked = clients.reduce((a, s) => a + s.answersAcked, 0);
  out.recovery = { clientsThatSawConflict: clients.filter((s) => s.conflicts).length, conflictsTotal: clients.reduce((a, s) => a + (s.conflicts || 0), 0), recoveredAfterMsMin: Math.min(...clients.filter((s) => s.recoveredAfterMs).map((s) => s.recoveredAfterMs)), recoveredAfterMsMax: Math.max(...clients.filter((s) => s.recoveredAfterMs).map((s) => s.recoveredAfterMs)), wentOffline: clients.filter((s) => s.wentOffline).length, messages: clients.reduce((m, s) => { for (const [k, v] of Object.entries(s.conflictMessages || {})) m[k] = (m[k] || 0) + v; return m; }, {}) };
  out.clients = { disrupted: clients.filter((s) => s.disrupted).length, finished: clients.filter((s) => s.finished).length, errors: clients.filter((s) => s.error).map((s) => s.error), resentAnswers: clients.reduce((a, s) => a + s.resentAnswers, 0), answersInDoubtResolvedByContinue: clients.reduce((a, s) => a + s.answersInDoubt, 0), answersAcknowledged: acked };
  out.db = { candidateTurnsStored: dbRows.reduce((a, r) => a + r.ans, 0), connectionLostEvents: dbRows.reduce((a, r) => a + r.lost, 0), pausedMsMax: Math.max(...dbRows.map((r) => r.paused_ms)), endedReasons: dbRows.reduce((m, r) => ((m[`${r.status}/${r.ended_reason}`] = (m[`${r.status}/${r.ended_reason}`] || 0) + 1), m), {}) };
  out.check = checkJob(jobId, logOffset, N);
  // an interview that was cut mid-reply: does the stored transcript contain the interrupted interviewer text?
  out.note = "Interviewer text is only written after the whole reply streamed; a kill mid-stream loses that partial reply and the next `continue` generates a different one.";
}

if (SCENARIO === "report" || SCENARIO === "sigterm") {
  await stub(`first=1200&chunk=150&chunks=8&report=slow&reportMs=${REPORT_MS}&reply=ok`);
  const { jobId, tokens } = await setupJobAndInvites(cookie, N, null, `crash${SCENARIO}`);
  // N candidates answer twice then end the interview themselves, which queues report generation in after().
  const stats = {};
  await Promise.all(tokens.map((t, i) => runner(i, t, stats, 2)));
  const completed = sqlRows(`select count(*) n from candidates where job_id='${jobId}' and status='completed'`)[0].n;
  const reportsNow = sqlRows(`select count(*) n from reports r join candidates c on c.id=r.candidate_id where c.job_id='${jobId}'`)[0].n;
  out.beforeSignal = { completed, reports: reportsNow };
  // for sigterm: also keep some interviews mid-stream
  let live = [];
  if (SCENARIO === "sigterm") {
    const extra = await setupJobAndInvites(cookie, 5, null, "crashsigterm-live");
    const s2 = {};
    live = extra.tokens.map((t, i) => runner(i, t, s2));
    await sleep(6000);
    out.liveStats = s2;
  }
  const victim = pid();
  const tSig = now();
  process.kill(victim, SCENARIO === "report" ? "SIGKILL" : "SIGTERM");
  while (alive(victim) && now() - tSig < 60_000) await sleep(50);
  out.processExitedAfterMs = alive(victim) ? "still running after 60 s" : Math.round(now() - tSig);
  if (alive(victim)) process.kill(victim, "SIGKILL");
  const reportsAtExit = sqlRows(`select count(*) n from reports r join candidates c on c.id=r.candidate_id where c.job_id='${jobId}'`)[0].n;
  out.reportsExistingRightAfterExit = reportsAtExit;
  await sleep(2000);
  out.bootMs = await bootServer();
  // Wave 2: reports are retried by the server's own maintenance timer (3 min after the request, timer every 60 s). The model
  // comes back healthy after the restart; poll for up to WAIT_S seconds and record the timeline. No recruiter page is opened.
  await stub("first=1200&chunk=150&chunks=8&report=valid&reportMs=0&reply=ok");
  const WAIT_S = Number(arg("wait-s", 330));
  out.timeline = [];
  const tWait = now();
  while (now() - tWait < WAIT_S * 1000) {
    await sleep(15_000);
    const r = sqlRows(`select count(*) n, sum(case when c.report_status='ready' then 1 else 0 end) ready, sum(case when c.report_status='failed' then 1 else 0 end) failed, sum(case when c.report_status='pending' then 1 else 0 end) pending, max(c.report_attempts) maxAttempts from candidates c where c.job_id='${jobId}'`)[0];
    const rep = sqlRows(`select count(*) n from reports r join candidates c on c.id=r.candidate_id where c.job_id='${jobId}'`)[0].n;
    out.timeline.push({ sAfterRestart: Math.round((now() - tWait) / 1000), reports: rep, ready: r.ready, failed: r.failed, pending: r.pending, maxAttempts: r.maxAttempts });
    if (rep >= N) break;
  }
  out.afterRestartAndWait = {
    completed: sqlRows(`select count(*) n from candidates where job_id='${jobId}' and status='completed'`)[0].n,
    reports: sqlRows(`select count(*) n from reports r join candidates c on c.id=r.candidate_id where c.job_id='${jobId}'`)[0].n,
    reportGeneratedAuditRows: sqlRows(`select count(*) n from audit_log where action='report_generated' and job_id='${jobId}'`)[0].n,
    completedWithoutReport: sqlRows(`select c.id from candidates c where c.job_id='${jobId}' and c.status='completed' and not exists (select 1 from reports r where r.candidate_id=c.id) limit 3`).length ? sqlRows(`select count(*) n from candidates c where c.job_id='${jobId}' and c.status='completed' and not exists (select 1 from reports r where r.candidate_id=c.id)`)[0].n : 0,
  };
  const sample = sqlRows(`select c.id from candidates c where c.job_id='${jobId}' and c.status='completed' and not exists (select 1 from reports r where r.candidate_id=c.id) limit 1`)[0];
  if (sample) {
    const page = await get(`/dashboard/candidates/${sample.id}`, cookie);
    out.recruiterPageForCandidateWithoutReport = { status: page.status, mentionsNoReport: /report/i.test(page.text), hasRegenerateButton: /egenerate/.test(page.text), snippet: (page.text.match(/(No report[^<]{0,120}|report[^<]{0,80}(not|yet|being)[^<]{0,80})/i) || [""])[0] };
  }
  await Promise.all(live).catch(() => {});
  if (SCENARIO === "sigterm") out.liveClients = Object.values(out.liveStats || {}).map((s) => ({ disrupted: s.disrupted, finished: s.finished, error: s.error }));
  out.check = checkJob(jobId, logOffset, N);
}

if (SCENARIO === "sigterm-parts") {
  // Isolates what delays shutdown after SIGTERM: (a) nothing in flight, (b) one live streaming turn, (c) one pending report.
  const exitAfter = async (label, setup) => {
    await stub(`first=1200&chunk=150&chunks=8&report=slow&reportMs=${REPORT_MS}&reply=ok`);
    const ctx = (await setup?.()) || {};
    const victim = pid();
    const t = now();
    process.kill(victim, "SIGTERM");
    let exited = null;
    while (now() - t < 90_000) { if (!alive(victim)) { exited = Math.round(now() - t); break; } await sleep(50); }
    if (exited === null) process.kill(victim, "SIGKILL");
    const probe = await fetch(`${BASE}/login`).then((r) => r.status, () => "refused");
    out[label] = { exitedAfterMs: exited ?? "still running after 90 s (SIGKILLed)", ...(ctx.after ? await ctx.after() : {}) };
    await sleep(500);
    await bootServer();
  };
  await exitAfter("a_idle", null);
  await exitAfter("b_live_stream", async () => {
    const { tokens } = await setupJobAndInvites(cookie, 1, null, "sigtermB");
    const r = await startInterview(tokens[0], "text"); await r.text();
    const ck = cookieFromSetCookie(r, "iv_session");
    const p = turn(ck, { kind: "continue" }); // takes ~2.4 s
    await sleep(600);
    return { after: async () => { const t = await p; return { streamOutcome: t.ok ? "completed normally" : `cut: status=${t.status} streamError=${t.streamError ?? ""} gotEndEvent=${!!t.end}` }; } };
  });
  await exitAfter("c_pending_report", async () => {
    const { tokens } = await setupJobAndInvites(cookie, 1, null, "sigtermC");
    const st = {}; await runner(0, tokens[0], st, 1);
    return { after: async () => ({ note: "interview ended just before SIGTERM; report takes ~" + (REPORT_MS / 1000) + "s per attempt with 2 SDK retries" }) };
  });
}

await stub("first=1200&chunk=150&chunks=8&report=valid&reportMs=0&reply=ok");
writeFileSync(path.join(ART_DIR, `sre-crash-${SCENARIO}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
process.exit(0);
