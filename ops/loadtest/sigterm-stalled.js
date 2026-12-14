// SIGTERM while a model stream is stalled (stub reply=hang). Does the server ever exit by itself?
// Needs llm-stub.js and a server started against it. Kills and restarts the server under test.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ART_DIR, ROOT, cookieFromSetCookie, now, recruiterLogin, setupJobAndInvites, sleep, startInterview, turn, BASE } from "./lib.js";
const stub = (qs) => fetch(`http://127.0.0.1:3315/__mode?${qs}`).then((r) => r.json());
const pidFile = path.join(ROOT, "ops/loadtest/.server.pid");
const pid = () => Number(readFileSync(pidFile, "utf8").trim());
const cookie = await recruiterLogin();
const { tokens } = await setupJobAndInvites(cookie, 1, null, "sigstall");
await stub("reply=hang&report=fail");
const r = await startInterview(tokens[0], "text"); await r.text();
const ck = cookieFromSetCookie(r, "iv_session");
let clientSaw = "pending";
turn(ck, { kind: "continue" }).then((t) => (clientSaw = `returned status=${t.status} ok=${t.ok} streamError=${t.streamError ?? ""}`));
await sleep(2000);
const p = pid(); const alive = () => { try { process.kill(p, 0); return true; } catch { return false; } };
const t0 = now(); process.kill(p, "SIGTERM");
while (alive() && now() - t0 < 60_000) await sleep(100);
const exited = alive() ? null : Math.round(now() - t0);
if (exited === null) process.kill(p, "SIGKILL");
const out = { sigtermWhileModelStreamStalled: { exitedAfterMs: exited ?? "still running after 60 s, SIGKILLed", clientSaw } };
await stub("reply=ok&report=valid&reportMs=0");
spawn("sh", [path.join(ROOT, "ops/loadtest/start-server.sh")], { detached: true, stdio: "ignore", env: process.env }).unref();
for (;;) { await sleep(200); try { if ((await fetch(`${BASE}/login`)).status === 200) break; } catch { /* booting */ } }
writeFileSync(path.join(ART_DIR, "sre-sigterm-stalled.json"), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
process.exit(0);
