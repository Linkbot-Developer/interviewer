# ops/loadtest

Plain Node scripts (Node 20+, no dependencies) that load-test and break the production build. Written for the `prod-ready` mission; wave 2 re-runs the same commands.

All scripts talk to `LOAD_BASE` (default `http://localhost:3314`) and read the SQLite file `LOAD_DB` (default `data/load.db`) **read-only** through the `sqlite3` CLI. Test-only credentials come from the mission brief.

| File | What it does |
|---|---|
| `start-server.sh` | Starts `next start` on `LOAD_PORT` (3314) with the test credentials and `DATABASE_URL=file:./data/load.db`; writes the PID to `.server.pid` (override: `LOAD_PIDFILE`). Extra env, such as `ANTHROPIC_BASE_URL`, passes through. |
| `run.js` | Main load run: login, create + publish a job, N invites, then N candidates run full text interviews concurrently (lobby, start, state, kickoff, answers as NDJSON streams, heartbeat every 10 s, events, end) while one recruiter refreshes the dashboard every 5 s. Samples server RSS/CPU every second, then runs `check.js`. Writes `.mission/prod-ready/artifacts/sre-load-<tag>.json`. |
| `check.js` | Post-run correctness: all candidates `completed`, `seq` exactly 1..k per candidate, roles alternate, one report each, no duplicate start/complete/report audit rows, `SQLITE_BUSY` count in the server log. |
| `concurrency.js` | Races: 10 simultaneous starts per token, 2 and 5 simultaneous answers, answer racing `continue`, 5 concurrent heartbeats after a 30 s gap. |
| `crash.js` | `--scenario midturn` (kill -9 during streaming, restart, clients resume like the real UI), `report` (kill -9 while reports generate), `sigterm`, `sigterm-parts`. Needs the LLM stub. |
| `llm-stub.js` | Loopback stand-in for the Claude Messages API: controllable first-token delay, token pace, 5xx, stalls. The only way to get realistic turn latency without a key. |
| `llm-failure.js` | Model returns 5xx / stalls mid-stream / report call never answers / SIGTERM while stalled. |
| `limiter.js` | Login limiter: per-process buckets, spoofed `X-Forwarded-For`, successful logins counted. |
| `stale.js` | Candidate vanishes: is the interview closed and scored without a recruiter looking? |
| `burst.js` | K simultaneous lobby GETs, reports connection error causes. |
| `stall.js` | Does a recruiter page load stall unrelated requests (event-loop blocking)? |

## Commands used for the report

```sh
# demo-mode server (no model key), one process
ops/loadtest/start-server.sh &
node ops/loadtest/run.js --n 10  --tag n10
node ops/loadtest/run.js --n 50  --tag n50
node ops/loadtest/run.js --n 150 --tag n150warm                      # all 150 candidates arrive in the same instant
node ops/loadtest/run.js --n 150 --ramp 10000 --tag n150ramp         # arrivals spread over 10 s
node ops/loadtest/run.js --n 150 --ramp 10000 --no-recruiter --tag n150ramp-norec
node ops/loadtest/run.js --n 150 --think 0-0 --tag n150burst         # no think time between answers
node ops/loadtest/burst.js --k 150 --rounds 3
node ops/loadtest/stall.js --paths /dashboard,/dashboard/audit --k 4
node ops/loadtest/limiter.js

# two processes on one DB file (second on port 3316), requests round-robined
LOAD_PORT=3316 LOAD_PIDFILE=$PWD/ops/loadtest/.server2.pid ops/loadtest/start-server.sh $PWD/ops/loadtest/server2.log &
LOAD_BASES=http://localhost:3314,http://localhost:3316 LOAD_EXTRA_LOGS=ops/loadtest/server2.log \
  node ops/loadtest/run.js --n 50 --think 0-500 --ramp 3000 --tag n50-two-procs

# realistic model latency: stub + server pointed at it
node ops/loadtest/llm-stub.js 3315 &
ANTHROPIC_API_KEY=stub ANTHROPIC_BASE_URL=http://127.0.0.1:3315 ops/loadtest/start-server.sh &
node ops/loadtest/concurrency.js --trials 12
export ANTHROPIC_API_KEY=stub ANTHROPIC_BASE_URL=http://127.0.0.1:3315
node ops/loadtest/crash.js --scenario midturn --n 20
node ops/loadtest/crash.js --scenario report --n 6 --report-ms 15000
node ops/loadtest/crash.js --scenario sigterm-parts --report-ms 8000
node ops/loadtest/llm-failure.js --hang-s 60
node ops/loadtest/stale.js --wait-s 140
```

Notes
- pnpm is not installed on this machine, so `start-server.sh` runs `./node_modules/.bin/next start` (what `pnpm exec next start` runs).
- Server actions are called over HTTP: login and `createJob` use the no-JS form protocol (`$ACTION_REF_1`, …); the others post a JSON argument list with the `Next-Action` header (ids come from `.next/server/server-reference-manifest.json`, so they change with every build).
- Server actions called without an `Origin` header make Next log `Missing origin header from a forwarded Server Actions request`; that warning comes from these scripts, not from browsers.
- The login limiter keys on `X-Forwarded-For`; `lib.js` sends a random one per run so repeated runs are not locked out (this is itself a finding).

## Wave 2 (fixed build)

The scripts now default to the fixed build: `LOAD_DIST_DIR=.next-wave2`, `LOAD_DB` `data/sre-w2.db`, log `ops/loadtest/server-w2.log`, artifacts in `.mission/prod-ready/artifacts/wave2/`. `start-server.sh` adds `NEXT_DIST_DIR`, `ALLOW_DEMO_MODE=true` and `APP_URL`. Differences from the commands above:

- `lib.js` posts the Settings form once (data-request contact) before inviting, and no longer sends `X-Forwarded-For` on login.
- Start is limited per address (300 / 10 min shared when no proxy is trusted). For runs above that, start the server with `TRUSTED_PROXY_HOPS=1` and run the client with `LOAD_XFF=1` (a distinct address per candidate).
- `llm-stub.js` has `report=valid&reportMs=0`, which returns a schema-valid assessment so a retried report can succeed. Use it for `crash.js` and `stale.js`; the default `report=fail` marks reports failed.
- `crash.js --scenario report` now polls for up to `--wait-s 330` s after the restart, because failed or pending reports are retried 3 minutes after the request by a 60 s timer.
- `limiter.js` alternates wrong passwords between ports 3314 and 3316; `PROXY_APPENDS=1` adds a fixed trailing address as a real proxy would.
- Login is limited to 8 attempts per address and 30 overall per 10 minutes, so space out runs (each run logs in once).

## Wave 3 and 5 (builds `.next-wave3`, `.next-wave5`)

Defaults now: `LOAD_DIST_DIR=.next-wave3`, DB `data/sre-w3.db`, log `server-w3.log`, artifacts in `.mission/prod-ready/artifacts/wave3/`. For the voice-only build set `LOAD_DIST_DIR=.next-wave5` and `LOAD_DATABASE_URL`/`LOAD_DB` to a fresh file. Artifacts go to the `ART_DIR` in `lib.js`; copy or rename them before re-running a script, because several write fixed file names.

- `lib.js` sends `allowText: true` on every invite (`LOAD_ALLOW_TEXT=0` to turn it off) and `setupJobAndInvites(..., { lengthMinutes, timeFactors, allowText })`.
- `burst-cause.mjs`: N simultaneous requests with listen-queue samples (`netstat -Lan`); `--serve PORT [--work ms] [--backlog n]` starts a control server in its own process, `--control PORT` tests it, `--lobby` uses one invite per request.
- `backup-drill.mjs`: runs `ops/backup.sh` every 500 ms while 100 interviews write, verifies every copy, restores one. `purge-test.mjs`: moves retention deadlines into the past and waits for the timer. `extra-time.mjs` (real time, about 39 min) and `extra-time-turns.mjs` (moved start times): the extra-time cap. `lock-clear.mjs`: start-up lock clear with a second process. `voice-only.mjs`: the 403 rules of the voice-only build.
