// Targeted race tests against one candidate / one token. Prints a JSON summary and writes it to artifacts.
// Usage: node ops/loadtest/concurrency.js [--trials 30]
import { writeFileSync } from "node:fs";
import path from "node:path";
import { ANSWERS, ART_DIR, cookieFromSetCookie, post, recruiterLogin, setupJobAndInvites, sleep, sqlRows, startInterview, turn } from "./lib.js";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const TRIALS = Number(arg("trials", 30));
const tag = `race${Date.now().toString(36)}`;
const cookie = await recruiterLogin();
const results = {};

const cid = (i) => sqlRows(`select id from candidates where name='Load Candidate ${tag}${i}'`)[0].id;
const turnsOf = (id) => sqlRows(`select seq, role, substr(text,1,40) t from turns where candidate_id='${id}' order by seq`);
const contiguous = (rows) => rows.every((r, i) => r.seq === i + 1) && rows.every((r, i) => (i === 0 ? r.role === "interviewer" : r.role !== rows[i - 1].role));
const section = (k) => console.error(`[done] ${k}: ${JSON.stringify(results[k])}`);
const tally = (arr) => arr.reduce((m, x) => ((m[x] = (m[x] || 0) + 1), m), {});

// ---- A. simultaneous starts for one token ----
{
  const K = 10;
  const { tokens } = await setupJobAndInvites(cookie, TRIALS, null, tag + "A");
  const statuses = [], perTrialOk = [];
  for (const tok of tokens) {
    const rs = await Promise.all(Array.from({ length: K }, () => startInterview(tok, "text")));
    const codes = rs.map((r) => r.status);
    await Promise.all(rs.map((r) => r.text()));
    statuses.push(...codes);
    perTrialOk.push(codes.filter((c) => c === 200).length);
  }
  const dupStarts = sqlRows(`select count(*) n from (select candidate_id from audit_log where action='interview_started' group by candidate_id having count(*)>1)`)[0].n;
  results.simultaneousStart = { tokens: TRIALS, requestsPerToken: K, statusTally: tally(statuses), winnersPerToken: tally(perTrialOk), tokensWithMoreThanOneWinner: perTrialOk.filter((n) => n > 1).length, candidatesWithDuplicateStartAudit: dupStarts };
  section("simultaneousStart");
}

// helper: fresh started candidate with a greeting already in place
const { tokens: B } = await setupJobAndInvites(cookie, TRIALS * 3 + 12, null, tag);
let used = 0;
async function freshCandidate() {
  const i = used++;
  const res = await startInterview(B[i], "text");
  await res.text();
  const ck = cookieFromSetCookie(res, "iv_session");
  const k = await turn(ck, { kind: "continue" });
  if (!k.ok) throw new Error("kickoff failed");
  return { i, ck, id: cid(i) };
}

// ---- B. two (and five) simultaneous answers ----
for (const par of [2, 5]) {
  const outcomes = [], bad = [], accepted = [];
  for (let t = 0; t < TRIALS; t++) {
    const c = await freshCandidate();
    const rs = await Promise.all(Array.from({ length: par }, (_, j) => turn(c.ck, { kind: "answer", text: `${ANSWERS[j % ANSWERS.length]} (parallel ${j})`, source: "text" })));
    outcomes.push(rs.map((r) => (r.ok ? "200-ok" : r.status === 200 ? `200-${r.errEvent ? "error-event:" + r.errEvent.message : "no-end"}` : String(r.status))).sort().join(" + "));
    const rows = turnsOf(c.id);
    const cand = rows.filter((r) => r.role === "candidate").length;
    if (!contiguous(rows)) bad.push({ candidate: c.id, candidateRows: cand, rows });
    accepted.push(cand);
  }
  results[`simultaneousAnswers_x${par}`] = { trials: TRIALS, outcomeTally: tally(outcomes), trialsWithBrokenSeqOrRoleOrder: bad.length, candidateAnswersSavedPerTrial: tally(accepted), examples: bad.slice(0, 2) };
  section(`simultaneousAnswers_x${par}`);
}

// ---- C. an answer racing a "continue" (what a client does after a dropped stream) ----
{
  const outcomes = [], bad = [];
  for (let t = 0; t < TRIALS; t++) {
    const c = await freshCandidate();
    const [a, k] = await Promise.all([turn(c.ck, { kind: "answer", text: ANSWERS[0], source: "text" }), turn(c.ck, { kind: "continue" })]);
    const label = (r) => (r.ok ? (r.end?.replay ? "200-replay" : "200-ok") : r.status === 200 ? `200-error-event:${r.errEvent?.message ?? "none"}` : String(r.status));
    outcomes.push(`answer:${label(a)} continue:${label(k)}`);
    const rows = turnsOf(c.id);
    if (!contiguous(rows)) bad.push({ candidate: c.id, rows });
  }
  results.answerRacingContinue = { trials: TRIALS, outcomeTally: tally(outcomes), trialsWithBadTranscript: bad.length, examples: bad.slice(0, 2) };
}

// ---- C2. wave 2: replyTo. A stale answer (replyTo != last interviewer seq) must get 409; a correct one 200 ----
{
  const c = await freshCandidate();
  const stale = await turn(c.ck, { kind: "answer", text: ANSWERS[0], source: "text", replyTo: 99 });
  const good = await turn(c.ck, { kind: "answer", text: ANSWERS[0], source: "text", replyTo: 1 });
  const again = await turn(c.ck, { kind: "answer", text: ANSWERS[1], source: "text", replyTo: 1 });
  results.replyTo = { staleReplyTo99: stale.status, correctReplyTo1: good.status, repeatOfAnsweredQuestion: again.status, transcriptOk: contiguous(turnsOf(c.id)) };
}

// ---- D. concurrent heartbeats after a 30 s connection gap (> 25 s drop threshold, < 120 s resume window) ----
{
  const cands = [];
  for (let t = 0; t < 5; t++) cands.push(await freshCandidate());
  await sleep(30_000);
  await Promise.all(cands.map((c) => Promise.all(Array.from({ length: 5 }, () => post("/api/interview/heartbeat", c.ck)))));
  const rows = cands.map((c) => ({
    paused_ms: sqlRows(`select paused_ms from candidates where id='${c.id}'`)[0].paused_ms,
    connection_lost_events: sqlRows(`select count(*) n from integrity_events where candidate_id='${c.id}' and type='connection_lost'`)[0].n,
  }));
  results.heartbeatsAfter30sGap = { candidates: 5, concurrentHeartbeatsEach: 5, expected: "1 connection_lost event and paused_ms ~ 30000", observed: rows };
}

writeFileSync(path.join(ART_DIR, `sre-concurrency${process.env.LOAD_SUFFIX || ""}.json`), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
