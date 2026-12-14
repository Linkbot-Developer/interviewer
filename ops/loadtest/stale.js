// A candidate answers twice and then closes the tab. Nothing in the server closes the interview or scores it
// until a recruiter happens to load /dashboard or the job page (sweepStale). Observes status without touching the dashboard.
// Usage: node ops/loadtest/stale.js [--wait-s 140]
import { writeFileSync } from "node:fs";
import path from "node:path";
import { ANSWERS, ART_DIR, cookieFromSetCookie, get, recruiterLogin, setupJobAndInvites, sleep, sqlRows, startInterview, turn } from "./lib.js";
const WAIT = Number((process.argv[process.argv.indexOf("--wait-s") + 1]) || 140);
const cookie = await recruiterLogin();
const { tokens } = await setupJobAndInvites(cookie, 1, null, "stale");
const r = await startInterview(tokens[0], "text"); await r.text();
const ck = cookieFromSetCookie(r, "iv_session");
await turn(ck, { kind: "continue" });
for (let i = 0; i < 2; i++) await turn(ck, { kind: "answer", text: ANSWERS[i], source: "text" });
const id = sqlRows("select id from candidates where name like '%stale0' order by created_at desc limit 1")[0].id;
const snap = () => sqlRows(`select status, ended_reason, (select count(*) from reports where candidate_id='${id}') reports from candidates where id='${id}'`)[0];
const out = { afterAbandon: snap() };
// Wave 2: poll instead of one sleep, so the time to closure is measured. Nothing touches the dashboard during this loop.
out.timeline = [];
const t0 = Date.now();
while (Date.now() - t0 < WAIT * 1000) {
  await sleep(10_000);
  const x = snap();
  out.timeline.push({ s: Math.round((Date.now() - t0) / 1000), ...x });
  if (x.status !== "started" && x.reports > 0) break;
}
out[`after_${WAIT}s_no_recruiter_activity`] = snap();
await get("/dashboard", cookie);
await sleep(3000);
out.after_recruiter_opens_dashboard = snap();
console.log(JSON.stringify(out, null, 2));
writeFileSync(path.join(ART_DIR, "sre-stale-interview.json"), JSON.stringify(out, null, 2));
