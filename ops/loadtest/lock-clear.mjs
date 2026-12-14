// Wave 3, side effect of the start-up lock clear: a SECOND process starting on the same database file clears the turn lock
// of a turn still streaming in the FIRST. Running two processes on one file is outside the documented contract (README: one process
// per SQLite file); this measures what a rolling restart would do. Needs the model stub (slow first token keeps the turn open).
// Usage: ANTHROPIC_API_KEY=stub ANTHROPIC_BASE_URL=http://127.0.0.1:3315 node ops/loadtest/lock-clear.mjs   (server A on 3314)
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ART_DIR, ROOT, recruiterLogin, setupJobAndInvites, startInterview, cookieFromSetCookie, turn, sleep, sqlRows } from "./lib.js";

const stub = (qs) => fetch(`http://127.0.0.1:3315/__mode?${qs}`).then((r) => r.json());
const cookie = await recruiterLogin();
const { tokens } = await setupJobAndInvites(cookie, 1, null, `lc${Date.now() % 10000}`);
const res = await startInterview(tokens[0], "text"); const cand = cookieFromSetCookie(res, "iv_session"); await res.text();
const id = sqlRows(`select id from candidates where token_hash is not null order by created_at desc limit 1`)[0].id;
await stub("first=100&chunk=50&chunks=4&reply=ok&report=valid&reportMs=0");
await turn(cand, { kind: "continue" });
await stub("first=15000&chunk=100&chunks=4");
const statsBefore = await fetch("http://127.0.0.1:3315/__stats").then((r) => r.json());
const t0 = Date.now();
const A = turn(cand, { kind: "answer", text: "First answer, streaming slowly.", source: "text", durationMs: 0 });
await sleep(1500);
const control = await turn(cand, { kind: "answer", text: "Second answer while the first is still running (control).", source: "text", durationMs: 0 });
const lockBefore = sqlRows(`select turn_started_at from candidates where id='${id}'`)[0].turn_started_at;
// start a second process on the same database file
const env = { ...process.env, LOAD_PORT: "3319", LOAD_PIDFILE: path.join(ROOT, "ops/loadtest/.server-lc.pid"), LOAD_LOG: path.join(ROOT, "ops/loadtest/server-w3-lc.log") };
spawn("sh", [path.join(ROOT, "ops/loadtest/start-server.sh")], { detached: true, stdio: "ignore", env }).unref();
for (;;) { await sleep(100); try { if ((await fetch("http://localhost:3319/api/health")).status === 200) break; } catch { /* */ } }
const lockAfter = sqlRows(`select turn_started_at from candidates where id='${id}'`)[0].turn_started_at;
const tThird = Date.now();
const second = await turn(cand, { kind: "answer", text: "Third answer after another process started.", source: "text", durationMs: 0 });
const a = await A;
const statsAfter = await fetch("http://127.0.0.1:3315/__stats").then((r) => r.json());
await sleep(500);
const out = {
  firstTurn: { status: a.status, ok: a.ok },
  secondWhileFirstRunning_beforeOtherProcessStarted: { status: control.status, message: control.events[0]?.error ?? null },
  modelStreamsStartedDuringTest: statsAfter.stream - statsBefore.stream, controlOnlyExpectedStreams: 1,
  turnLockBefore: lockBefore, turnLockAfterOtherProcessStarted: lockAfter,
  thirdAfterOtherProcessStarted: { status: second.status, ok: second.ok, message: second.events[0]?.error ?? null, sentAtMsSinceFirst: tThird - t0, answeredAfterMs: Date.now() - tThird },
  turnsInDb: sqlRows(`select seq, role, substr(text,1,40) t from turns where candidate_id='${id}' order by seq, id`),
};
await stub("first=1200&chunk=150&chunks=8");
process.kill(Number(readFileSync(path.join(ROOT, "ops/loadtest/.server-lc.pid"), "utf8")), "SIGTERM");
writeFileSync(path.join(ART_DIR, "sre-lock-clear-second-process.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
