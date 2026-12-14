// Wave 3, item 6: does "Extra time" stretch the hard cap? Real time, no clock tricks.
// Two interviews on a 15-minute job, one at 100% and one at 150%, both kept alive by heartbeats only.
// Code says the cap is allowed*1.5 + 5 min: 100% -> 27.5 min, 150% -> 38.75 min.
// Usage: LOAD_BASES=http://localhost:3316 LOAD_DB=data/sre-w3-extra.db node ops/loadtest/extra-time.mjs
import { writeFileSync } from "node:fs";
import path from "node:path";
import { recruiterLogin, setupJobAndInvites, startInterview, cookieFromSetCookie, post, get, sqlRows, sleep, ART_DIR, BASE } from "./lib.js";

const cookie = await recruiterLogin();
const { jobId, tokens } = await setupJobAndInvites(cookie, 2, null, "extra", { lengthMinutes: 15, timeFactors: [100, 150] });
const labels = ["100%", "150%"];
const sessions = [];
for (let i = 0; i < 2; i++) {
  const res = await startInterview(tokens[i], "text");
  const c = cookieFromSetCookie(res, "iv_session");
  await res.text();
  if (!c) throw new Error(`start failed for ${labels[i]}: HTTP ${res.status}`);
  sessions.push({ label: labels[i], cookie: c, token: tokens[i], closedAtS: null });
}
const t0 = Date.now();
const out = { base: BASE, jobId, lengthMinutes: 15, startedAt: new Date(t0).toISOString(), expectedCapMin: { "100%": 15 * 1.5 + 5, "150%": 15 * 1.5 * 1.5 + 5 }, states: [], closed: [] };
for (const s of sessions) {
  const st = await get("/api/interview/state", s.cookie);
  out.states.push({ label: s.label, state: JSON.parse(st.text) });
}
console.log("started; totalMs per candidate:", JSON.stringify(out.states.map((x) => [x.label, x.state?.state?.totalMs ?? x.state?.totalMs])));
while (sessions.some((s) => s.closedAtS === null)) {
  for (const s of sessions) {
    if (s.closedAtS !== null) continue;
    const r = await post("/api/interview/heartbeat", s.cookie);
    const st = r.json?.status;
    if (r.status !== 200 || st !== "started") {
      s.closedAtS = Math.round((Date.now() - t0) / 1000);
      out.closed.push({ label: s.label, atS: s.closedAtS, http: r.status, status: st });
      console.log(`${s.label} -> HTTP ${r.status} status=${st} at ${s.closedAtS}s (${(s.closedAtS / 60).toFixed(2)} min)`);
    }
  }
  await sleep(10_000);
}
out.db = sqlRows(`select time_factor, status, ended_reason, started_at, completed_at from candidates where job_id='${jobId}' order by time_factor`);
writeFileSync(path.join(ART_DIR, "sre-extra-time-realtime.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.db));
