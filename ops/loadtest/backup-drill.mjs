// Wave 3, item 3: backup and restore drill for ops/backup.sh on a database that is being written to.
//  1. start a server on its own port and its own database (demo mode, so turns are fast and writes are dense)
//  2. drive N interviews (run.js) while ops/backup.sh runs every --every ms against the live file
//  3. for every copy: integrity_check, transcript contiguity, and "is every row also in the live database, byte for byte"
//  4. stop the server, put the middle copy in place the way README says (replace file, delete -wal/-shm), start again,
//     and read the data back through the app
// Usage: node ops/loadtest/backup-drill.mjs [--n 100] [--ramp 20000] [--every 500] [--port 3318]
import { spawn, execFile, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ART_DIR, ROOT, actionIds, recruiterLogin, sleep, sqlRows, get, now } from "./lib.js";

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const N = Number(arg("n", 100)), RAMP = Number(arg("ramp", 20000)), EVERY = Number(arg("every", 500)), PORT = arg("port", "3318");
const BASE_URL = `http://localhost:${PORT}`;
const DB = path.join(ROOT, "data/sre-w3-backup.db");
const OUT = path.join(ROOT, "ops/loadtest/backups-w3");
const PIDFILE = path.join(ROOT, "ops/loadtest/.server-backup.pid");
const env = { ...process.env, LOAD_PORT: PORT, LOAD_DATABASE_URL: "file:./data/sre-w3-backup.db", LOAD_PIDFILE: PIDFILE, LOAD_LOG: path.join(ROOT, "ops/loadtest/server-w3-backup.log"), LOAD_BASES: BASE_URL, LOAD_DB: DB };
delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_BASE_URL; // demo mode: no model latency, densest writes

for (const f of [DB, DB + "-wal", DB + "-shm"]) rmSync(f, { force: true });
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });

async function boot() {
  spawn("sh", [path.join(ROOT, "ops/loadtest/start-server.sh")], { detached: true, stdio: "ignore", env }).unref();
  for (;;) { await sleep(100); try { if ((await fetch(`${BASE_URL}/api/health`)).status === 200) break; } catch { /* not up */ } }
}
const stopServer = async () => {
  const pid = Number(readFileSync(PIDFILE, "utf8").trim());
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 100; i++) { await sleep(100); try { process.kill(pid, 0); } catch { return; } }
  throw new Error("server did not stop");
};

await boot();
const out = { port: PORT, n: N, rampMs: RAMP, everyMs: EVERY, backups: [], load: null };
const t0 = now();
const load = new Promise((resolve) => {
  const child = spawn("node", [path.join(ROOT, "ops/loadtest/run.js"), "--n", String(N), "--think", "0-200", "--ramp", String(RAMP), "--hb", "1500", "--tag", "backupdrill", "--no-recruiter"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let buf = ""; child.stdout.on("data", (d) => (buf += d)); child.stderr.on("data", (d) => (buf += d));
  child.on("exit", (code) => resolve({ code, tail: buf.split("\n").filter((l) => !/Warning|Reparsing|eliminate|trace-warn/.test(l)).slice(-12) }));
});
let loadDone = false; load.then(() => (loadDone = true));
// Wait for the first rows to exist, then back up in a loop for as long as the load runs.
while (!existsSync(DB)) await sleep(100);
let seq = 0;
while (!loadDone || seq < 3) {
  const t = now();
  const r = await new Promise((resolve) =>
    execFile("sh", [path.join(ROOT, "ops/backup.sh"), DB, OUT], { env: { ...process.env, KEEP_DAYS: "14" } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout: stdout.trim(), stderr: stderr.trim() })),
  );
  const rec = { seq: ++seq, atS: Math.round((now() - t0) / 100) / 10, ms: Math.round(now() - t), exit: r.code, file: r.stdout ? path.basename(r.stdout) : null, stderr: r.stderr.slice(0, 200) };
  out.backups.push(rec);
  if (r.code !== 0) console.log("BACKUP FAILED", JSON.stringify(rec));
  await sleep(EVERY);
  if (loadDone && seq >= 3) break;
}
out.load = await load;
console.log("load finished", JSON.stringify(out.load));
const ok = out.backups.filter((b) => b.exit === 0);
console.log(`backups: ${out.backups.length} run, ${ok.length} exit 0, ${out.backups.length - ok.length} failed; ms min/median/max = ${Math.min(...ok.map((b) => b.ms))}/${ok.map((b) => b.ms).sort((a, b) => a - b)[Math.floor(ok.length / 2)]}/${Math.max(...ok.map((b) => b.ms))}`);

// ---- verify every copy ----
// A copy is a WAL-mode file: sqlite3 -readonly cannot open it without -wal/-shm beside it, so each copy is verified from a scratch duplicate.
const VERIFY = path.join(OUT, "_verify"); mkdirSync(VERIFY, { recursive: true });
const q = (file, sql) => execFileSync("sqlite3", [file, sql], { encoding: "utf8" }).trim();
await sleep(1500); // let the last writes land
const live = (sql) => q(DB, sql);
out.live = { candidates: +live("select count(*) from candidates"), turns: +live("select count(*) from turns") };
// Runs started within the same second share a file name and the later one overwrites the earlier one: verify each surviving file once.
const names = [...new Set(ok.map((b) => b.file))];
out.distinctFiles = names.length;
const seen = new Set();
for (const b of ok.filter((x) => (seen.has(x.file) ? false : seen.add(x.file)))) {
  const f = path.join(VERIFY, b.file); copyFileSync(path.join(OUT, b.file), f);
  b.integrity = q(f, "pragma integrity_check");
  b.fkViolations = q(f, "pragma foreign_key_check").split("\n").filter(Boolean).length;
  b.candidates = +q(f, "select count(*) from candidates");
  b.turns = +q(f, "select count(*) from turns");
  // gaps in a transcript would mean a torn snapshot
  b.transcriptGaps = +q(f, "select count(*) from (select candidate_id, count(*) c, max(seq) m from turns group by candidate_id) where c <> m");
  // every row in the copy exists unchanged in the live file (copy is a point in the past, never something else)
  b.turnsNotInLiveOrChanged = +execFileSync("sqlite3", ["-readonly", DB, `attach '${f}' as b; select count(*) from b.turns t left join main.turns m on m.id=t.id where m.id is null or m.text<>t.text or m.seq<>t.seq or m.candidate_id<>t.candidate_id;`], { encoding: "utf8" }).trim();
  b.candidatesNotInLive = +execFileSync("sqlite3", ["-readonly", DB, `attach '${f}' as b; select count(*) from b.candidates t left join main.candidates m on m.id=t.id where m.id is null;`], { encoding: "utf8" }).trim();
}
const verified = ok.filter((b) => b.integrity !== undefined);
const bad = verified.filter((b) => b.integrity !== "ok" || b.fkViolations || b.transcriptGaps || b.turnsNotInLiveOrChanged || b.candidatesNotInLive);
console.log(`verified ${verified.length} distinct copies (from ${ok.length} runs): ${bad.length} with a problem; turns in copies ${verified[0].turns}..${verified[verified.length - 1].turns}, live ${out.live.turns}`);
if (bad.length) console.log("PROBLEMS", JSON.stringify(bad.slice(0, 3)));

// ---- restore the middle copy, as README says ----
const mid = verified[Math.floor(verified.length / 2)];
const copy = path.join(VERIFY, mid.file);
await stopServer();
const liveAside = DB + ".live-before-restore";
renameSync(DB, liveAside);
for (const s of ["-wal", "-shm"]) rmSync(DB + s, { force: true });
copyFileSync(copy, DB);
await boot();
const restored = { copy: mid.file, copyCandidates: mid.candidates, copyTurns: mid.turns, health: (await fetch(`${BASE_URL}/api/health`)).status };
restored.dbAfterBoot = { integrity: q(DB, "pragma integrity_check"), candidates: +q(DB, "select count(*) from candidates"), turns: +q(DB, "select count(*) from turns") };
// read data back through the application: sign in, open a completed candidate's review page, check the transcript text is on it
const cookie = await recruiterLogin();
const sample = sqlRows("select c.id, c.name, (select count(*) from turns t where t.candidate_id=c.id) n from candidates c where c.status='completed' order by n desc limit 1", DB)[0];
const page = await get(`/dashboard/candidates/${sample.id}`, cookie);
const firstTurn = sqlRows(`select text from turns where candidate_id='${sample.id}' and role='candidate' order by seq limit 1`, DB)[0]?.text ?? "";
restored.reviewPage = { candidate: sample.id, turns: sample.n, http: page.status, containsFirstAnswer: page.text.replace(/&#x27;/g, "'").includes(firstTurn.slice(0, 40)), bytes: page.text.length };
// in-progress interviews at the instant of the copy are closed by the maintenance timer (their last-seen time is old)
await sleep(150_000);
restored.afterMaintenance = sqlRows("select status, count(*) n from candidates group by status", DB);
out.restore = restored;
console.log("restore", JSON.stringify(restored));
await stopServer();
writeFileSync(path.join(ART_DIR, "sre-backup-drill.json"), JSON.stringify(out, null, 1));
