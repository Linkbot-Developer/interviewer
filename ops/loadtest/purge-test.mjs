// Wave 3, item 4: is expired candidate data purged by the in-process timer, with nobody looking at a page?
// The server cannot be given a different clock, so the retention deadline is moved into the past with sqlite3 on the
// test database (the same column the invite flow fills in) and the timer is then left alone. No HTTP request is made
// to the recruiter dashboard after the update; the only traffic is a heartbeat that keeps one live interview alive.
// Usage: node ops/loadtest/purge-test.mjs          (server on LOAD_BASES / 3314, database LOAD_DB)
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ART_DIR, DB_FILE, LOG_FILE, recruiterLogin, setupJobAndInvites, startInterview, cookieFromSetCookie, post, sleep, sqlRows } from "./lib.js";

const run = (sql) => execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB_FILE, sql], { encoding: "utf8" }).trim();
const bytesHave = (needle) => [DB_FILE, DB_FILE + "-wal"].filter(existsSync).some((f) => readFileSync(f).includes(Buffer.from(needle)));
const q = (sql) => sqlRows(sql);

// candidates to purge: 3 completed ones from an earlier run; control: 1 completed with a future deadline
const done = q("select id, name from candidates where status='completed' and deleted_at is null order by id limit 4");
const [A1, A2, A3, B] = done;
const cookie = await recruiterLogin();
const { jobId, tokens } = await setupJobAndInvites(cookie, 2, null, `purge${Date.now() % 10000}`);
const startRes = await startInterview(tokens[0], "text");
const live = cookieFromSetCookie(startRes, "iv_session");
await startRes.text();
const C = q(`select id from candidates where job_id='${jobId}' order by created_at limit 2`);
const startedId = q(`select id from candidates where job_id='${jobId}' and status='started'`)[0].id;
const unstartedId = q(`select id from candidates where job_id='${jobId}' and status='invited'`)[0].id;

// unique, findable text in each target's transcript, and in the notes column
const marks = {};
for (const c of [A1, A2, A3, B]) { marks[c.id] = `PURGEMARK_${c.id}`; run(`update turns set text = text || ' ${marks[c.id]}' where candidate_id='${c.id}' and seq=1; update candidates set note='${marks[c.id]}_note' where id='${c.id}';`); }
const before = Object.fromEntries([A1, A2, A3, B, { id: startedId }, { id: unstartedId }].map((c) => [c.id, q(`select status, name, (select count(*) from turns t where t.candidate_id=c.id) turns, (select count(*) from reports r where r.candidate_id=c.id) reports, purge_after, deleted_at from candidates c where id='${c.id}'`)[0]]));
const markersBefore = Object.fromEntries(Object.entries(marks).map(([id, m]) => [id, bytesHave(m)]));
const auditBefore = +run("select count(*) from audit_log where action='retention_purge'");

const T0 = Date.now();
const past = T0 - 60_000, future = T0 + 30 * 86400_000;
run(`update candidates set purge_after=${past} where id in ('${A1.id}','${A2.id}','${A3.id}','${startedId}','${unstartedId}'); update candidates set purge_after=${future} where id='${B.id}';`);
console.log("deadlines moved at", new Date(T0).toISOString(), "-> waiting for the timer (60 s interval); only a heartbeat on the live interview is sent");

let purgedAtS = null, polls = 0;
for (let i = 0; i < 100 && purgedAtS === null; i++) {
  await post("/api/interview/heartbeat", live);
  await sleep(2000); polls++;
  if (q(`select count(*) n from candidates where id in ('${A1.id}','${A2.id}','${A3.id}') and deleted_at is not null`)[0].n === 3) purgedAtS = Math.round((Date.now() - T0) / 100) / 10;
}
await sleep(3000);
const after = Object.fromEntries(Object.keys(before).map((id) => [id, q(`select status, name, note, (select count(*) from turns t where t.candidate_id=c.id) turns, (select count(*) from reports r where r.candidate_id=c.id) reports, (select count(*) from integrity_events e where e.candidate_id=c.id) events, deleted_at from candidates c where id='${id}'`)[0]]));
const out = {
  jobId, deadlineMovedAt: new Date(T0).toISOString(), purgedAfterS: purgedAtS,
  before, after,
  markersBeforeInDbFile: markersBefore,
  markersAfterInDbFileOrWal: Object.fromEntries(Object.entries(marks).map(([id, m]) => [id, bytesHave(m)])),
  nameBytesAfter: Object.fromEntries([A1, A2, A3].map((c) => [c.id, bytesHave(c.name)])),
  audit: q("select actor, action, detail, created_at from audit_log where action in ('retention_purge','candidate_data_deleted') order by created_at desc limit 6"),
  auditRetentionPurgeRowsAdded: +run("select count(*) from audit_log where action='retention_purge'") - auditBefore,
  logLines: readFileSync(LOG_FILE, "utf8").split("\n").filter((l) => /maintenance/.test(l)).slice(-4),
};
writeFileSync(path.join(ART_DIR, "sre-retention-purge.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ purgedAfterS: out.purgedAfterS, markersBefore: out.markersBeforeInDbFile, markersAfter: out.markersAfterInDbFileOrWal, nameBytesAfter: out.nameBytesAfter, auditAdded: out.auditRetentionPurgeRowsAdded }));
for (const [id, a] of Object.entries(after)) console.log(id, JSON.stringify(a));
