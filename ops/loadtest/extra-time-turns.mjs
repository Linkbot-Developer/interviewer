// Wave 3, item 6 (fast variant): same question as extra-time.mjs but with start times moved back in the test database,
// so the turn engine (total_time / round_time) can be exercised too. 15-minute job: standard cap 27.5 min, 150% cap 38.75 min.
// Usage: node ops/loadtest/extra-time-turns.mjs      (server on LOAD_BASES / 3314 with the model stub)
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { ANSWERS, ART_DIR, DB_FILE, recruiterLogin, setupJobAndInvites, startInterview, cookieFromSetCookie, post, turn, sqlRows } from "./lib.js";

const run = (sql) => execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB_FILE, sql], { encoding: "utf8" }).trim();
const cookie = await recruiterLogin();
const { jobId, tokens } = await setupJobAndInvites(cookie, 2, null, `xt${Date.now() % 10000}`, { lengthMinutes: 15, timeFactors: [100, 150] });
const who = [{ label: "100%" }, { label: "150%" }];
for (let i = 0; i < 2; i++) {
  const res = await startInterview(tokens[i], "text"); who[i].cookie = cookieFromSetCookie(res, "iv_session"); await res.text();
  who[i].id = sqlRows(`select id from candidates where job_id='${jobId}' and time_factor=${i ? 150 : 100}`)[0].id;
}
const snap = (w) => { const r = sqlRows(`select status, ended_reason, json_extract(state,'$.roundIndex') roundIndex, json_extract(state,'$.askedInRound') asked, time_factor from candidates where id='${w.id}'`)[0]; return r; };
const back = (w, min) => run(`update candidates set started_at = ${Date.now() - min * 60_000}, last_seen_at = ${Date.now()} where id='${w.id}'`);
const out = { jobId, lengthMinutes: 15, steps: [] };
const log = (step, data) => { out.steps.push({ step, ...data }); console.log(step, JSON.stringify(data)); };

// 1. one normal answer each (round 0)
for (const w of who) { await turn(w.cookie, { kind: "continue" }); await turn(w.cookie, { kind: "answer", text: ANSWERS[0], source: "text", durationMs: 0 }); }
log("1 after first answer", { "100%": snap(who[0]), "150%": snap(who[1]) });

// 2. 16 minutes in = past the standard 15 minutes; answer again
for (const w of who) back(w, 16);
for (const w of who) await turn(w.cookie, { kind: "answer", text: ANSWERS[1], source: "text", durationMs: 0 });
const rounds = sqlRows(`select json_extract(guide,'$.rounds') r from jobs where id='${jobId}'`)[0];
log("2 answered at 16 min (standard length 15, 150% allowance 22.5)", { "100%": snap(who[0]), "150%": snap(who[1]), roundsInGuide: JSON.parse(rounds.r).length });

// 3. 29 minutes in: past the standard cap (27.5), inside the stretched one (38.75)
for (const w of who) back(w, 29);
const hb = {};
for (const w of who) { const r = await post("/api/interview/heartbeat", w.cookie); hb[w.label] = { http: r.status, status: r.json?.status }; }
log("3 heartbeat at 29 min", { heartbeat: hb, "100%": snap(who[0]), "150%": snap(who[1]) });

// 4. 40 minutes in: past the stretched cap as well
back(who[1], 40);
const r4 = await post("/api/interview/heartbeat", who[1].cookie);
log("4 150% heartbeat at 40 min", { heartbeat: { http: r4.status, status: r4.json?.status }, "150%": snap(who[1]) });
writeFileSync(path.join(ART_DIR, "sre-extra-time-turns.json"), JSON.stringify(out, null, 1));
