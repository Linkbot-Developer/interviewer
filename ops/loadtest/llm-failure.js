// What a candidate and a recruiter experience when the model API misbehaves. Needs llm-stub.js and a server started against it.
//   A  streaming 5xx            -> time until the scripted fallback answers, and whether it is flagged
//   B  stream opens then stalls -> does the turn ever return? (observed for --hang-s seconds)
//   C  report call never answers-> does a report ever appear? (observed for --hang-s seconds)
import { readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { ART_DIR, BASE, cookieFromSetCookie, get, now, post, recruiterLogin, setupJobAndInvites, sleep, sqlRows, startInterview, turn } from "./lib.js";
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const HANG_S = Number(arg("hang-s", 75));
const stub = (qs) => fetch(`http://127.0.0.1:3315/__mode?${qs}`).then((r) => r.json());
const cookie = await recruiterLogin();
const { jobId, tokens } = await setupJobAndInvites(cookie, 3, null, "llmfail");
const begin = async (tok) => { const r = await startInterview(tok, "text"); await r.text(); return cookieFromSetCookie(r, "iv_session"); };
const out = {};
const within = (p, ms, onTimeout) => Promise.race([p, sleep(ms).then(() => onTimeout)]);
const say = (k) => console.error(`[done] ${k}: ${JSON.stringify(out[k])}`);

// A
await stub("reply=error500&report=fail");
const a = await begin(tokens[0]);
const t = await turn(a, { kind: "continue" });
out.A_streaming5xx = { ok: t.ok, seconds: Math.round(t.total / 100) / 10, flaggedDemoFallback: t.end?.demo, replyStart: t.text.slice(0, 60), stubRequests: await fetch("http://127.0.0.1:3315/__stats").then((r) => r.json()) };
say("A_streaming5xx");

// B + C in parallel
await stub("reply=ok&report=hang");
const c = await begin(tokens[2]);
await turn(c, { kind: "continue" });
await turn(c, { kind: "answer", text: "I did a thing.", source: "text" });
await post("/api/interview/end", c);
await stub("reply=hang&report=hang");
const b = await begin(tokens[1]);
let bDone = null;
const bTurn = turn(b, { kind: "continue" }).then((r) => (bDone = { returnedAfterS: Math.round(r.total / 100) / 10, ok: r.ok, status: r.status }));
const t0 = now();
const hb = [];
while (now() - t0 < HANG_S * 1000) {
  await sleep(10_000);
  const h = await post("/api/interview/heartbeat", b);
  hb.push(h.status);
}
out.B_streamStalls = { observedSeconds: HANG_S, turnReturned: bDone, bTurnEvents: (await within(bTurn, 1, null), null), heartbeatStatuses: hb, secondTurnWhileFirstIsStalled: await within(turn(b, { kind: "answer", text: "hello", source: "text" }).then((r) => `returned ${r.status}`), 20_000, "no response after 20 s either") };
say("B_streamStalls");
const cid3 = sqlRows(`select id from candidates where job_id='${jobId}' and name like '%llmfail2'`)[0].id;
out.C_reportCallNeverAnswers = {
  observedSeconds: HANG_S,
  candidateStatus: sqlRows(`select status from candidates where id='${cid3}'`)[0].status,
  reportExists: sqlRows(`select count(*) n from reports where candidate_id='${cid3}'`)[0].n > 0,
  reportState: sqlRows(`select report_status, report_error, report_attempts from candidates where id='${cid3}'`)[0],
  heuristicReportStored: sqlRows(`select count(*) n from reports where candidate_id='${cid3}' and json_extract(report,'$.heuristic')=1`)[0].n > 0,
};
say("C_reportCallNeverAnswers");

// D: SIGTERM while a model stream is stalled and a report call is hanging
{
  const pidFile = path.join(path.dirname(new URL(import.meta.url).pathname), ".server.pid");
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const ts = now();
  process.kill(pid, "SIGTERM");
  while (alive() && now() - ts < 40_000) await sleep(100);
  const exited = alive() ? null : Math.round(now() - ts);
  if (exited === null) process.kill(pid, "SIGKILL");
  out.D_sigtermWhileModelStalled = { exitedAfterMs: exited ?? "still running after 40 s, SIGKILLed" };
  say("D_sigtermWhileModelStalled");
  spawn("sh", [path.join(path.dirname(pidFile), "start-server.sh")], { detached: true, stdio: "ignore", env: process.env }).unref();
}
await stub("reply=ok&report=fail");
writeFileSync(path.join(ART_DIR, "sre-llm-failure.json"), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
process.exit(0);
