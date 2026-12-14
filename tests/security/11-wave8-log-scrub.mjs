// N4 / N4b: candidate text must not reach the server log, including when a database statement fails and nobody
// catches the error (Next prints those itself, with the failed statement's parameters).
//   SERVER_LOG=<file the server's stdout/stderr goes to> node tests/security/11-wave8-log-scrub.mjs
// To make real statements fail on MY OWN test database, it plants SQLite triggers that abort a write whose text
// contains FAILME, then drops them again. Each case carries a unique canary word; none may appear in the log.
import { readFileSync, statSync } from "node:fs";
import { callAction, check, finish, fixture, raw, saveNoteForm, startInterview } from "./lib/http.mjs";

const LOG = process.env.SERVER_LOG ?? "/private/tmp/claude-501/s/787476521734/scratchpad/appsec-server.log";
const f = await fixture();
const run = Date.now().toString(36).toUpperCase();
const J = { "Content-Type": "application/json" };
const post = (p, cookie, body) => raw(p, { method: "POST", headers: { ...J, Cookie: cookie }, body: JSON.stringify(body) });
const sql = async (q, args = []) => (await f.db.execute({ sql: q, args })).rows;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const size = () => statSync(LOG).size;
const since = (from) => readFileSync(LOG).subarray(from).toString("utf8"); // byte offsets: the log holds multi-byte characters

const triggers = {
  fail_note: "BEFORE UPDATE OF note ON candidates WHEN NEW.note LIKE '%FAILME%'",
  fail_invite: "BEFORE INSERT ON candidates WHEN NEW.name LIKE '%FAILME%'",
  fail_event: "BEFORE INSERT ON integrity_events WHEN NEW.detail LIKE '%FAILME%'",
  fail_turn: "BEFORE INSERT ON turns WHEN NEW.text LIKE '%FAILME%'",
};
try {
  for (const [name, when] of Object.entries(triggers)) await f.db.execute(`create trigger if not exists ${name} ${when} begin select raise(abort, 'simulated failure'); end`);

  const cases = [];
  // Next prints an uncaught error some time after the response, so each case is judged on the log from its start to the
  // END of the run (after a final wait), not on a fixed window. Canaries are unique per case, so later lines cannot confuse it.
  const runCase = async (label, canaries, marker, fn) => {
    const from = size();
    const res = await fn().catch((e) => ({ status: "threw " + e.name }));
    await wait(300);
    cases.push({ label, canaries, marker, from, status: res?.status });
  };

  // a started, typed-allowed candidate for the candidate-side cases, and a finished one for the note
  const S = await startInterview(await f.invite("Log Probe", `logprobe-${run}@example.com`, true), "text");
  await post("/api/interview/turn", S.cookie, { kind: "continue" });
  const done = await startInterview(await f.invite("Log Done", `logdone-${run}@example.com`, true), "text");
  const doneId = done.cookie.split("=")[1].split(".")[0];
  await post("/api/interview/turn", done.cookie, { kind: "continue" });
  await post("/api/interview/turn", done.cookie, { kind: "answer", text: "a plain answer with enough words to count as an answer", source: "text" });
  await post("/api/interview/end", done.cookie, {});
  const probeInvited = await f.invite("Probe Invited", `probeinv-${run}@example.com`, false);
  void probeInvited;
  const invitedId = (await sql("select id from candidates where email=?", [`probeinv-${run}@example.com`]))[0].id;

  await runCase("N4b repro: setAllowText(id, null)", [], null, () => callAction("setAllowText", [invitedId, null], { cookie: f.cookie }));
  await runCase("reviewer note save fails (uncaught in the action)", [`CANARYNOTE${run}`], /Failed query: update "candidates" set "note"/, () => saveNoteForm(f.cookie, doneId, `FAILME CANARYNOTE${run} she mentioned a health condition`));
  await runCase("invite creation fails (name and e-mail are parameters)", [`CANARYNAME${run}`, `canary-${run}@leak.example`], /Failed query: insert into "candidates"/, () => callAction("createInviteAction", [f.jobId, { name: `FAILME CANARYNAME${run}`, email: `canary-${run}@leak.example` }], { cookie: f.cookie }));
  await runCase("session signal insert fails (candidate-controlled detail)", [`CANARYEVENT${run}`], /Failed query: insert into "integrity_events"/, () => post("/api/interview/events", S.cookie, { type: "paste", detail: `FAILME CANARYEVENT${run}` }));
  await runCase("answer insert fails (candidate answer text)", [`CANARYANSWER${run}`], null, () => post("/api/interview/turn", S.cookie, { kind: "answer", text: `FAILME CANARYANSWER${run} my salary is high`, source: "text" }));

  await wait(2500);
  let n = 0;
  for (const c of cases) {
    n++;
    c.out = since(c.from);
    const leaked = c.canaries.filter((w) => c.out.includes(w));
    const diag = c.marker ? c.marker.test(c.out) : /Failed query|simulated failure|SQLITE|constraint|removed/i.test(c.out);
    const paramsValues = [...c.out.matchAll(/params:\s*([^\n\]]{1,120})/g)].map((m) => m[1].trim()).filter((v) => v && !/^\[removed/.test(v));
    const isRepro = !c.marker; // cases without a marker (the N4b repro, which is now refused before the database, and the answer path, which catches its own error and answers 409) need no log line; nothing may leak in any case
    check(`G${n}`, `${c.label}: no candidate text and no parameter values in the server log${isRepro ? "" : " (and the failure is still logged)"}`,
      leaked.length === 0 && paramsValues.length === 0 && (isRepro || diag),
      `response ${c.status}; leaked canaries: ${leaked.join(", ") || "none"}; unscrubbed "params:" values: ${paramsValues.length ? JSON.stringify(paramsValues.slice(0, 2)) : "none"}; failure still logged: ${diag}; ${c.out.split("\n").filter(Boolean).length} new log lines`);
  }
  // the structured logger lines must still be valid JSON
  const all = since(0).split("\n").filter((l) => l.startsWith("{"));
  const badJson = all.filter((l) => { try { JSON.parse(l); return false; } catch { return true; } });
  check("G6", "every structured log line (starting with '{') is still valid JSON after scrubbing", badJson.length === 0, `${all.length} JSON lines, ${badJson.length} unparseable`);
  const nonBool = [];
  for (const v of ["false", "0", 1, {}, [], null]) {
    const em = `nb-${nonBool.length}-${run}@example.com`;
    await f.invite("NonBool", em, false);
    const id = (await sql("select id from candidates where email=?", [em]))[0].id;
    await callAction("setAllowText", [id, v], { cookie: f.cookie });
    nonBool.push(`${JSON.stringify(v)}->${(await sql("select allow_text a from candidates where id=?", [id]))[0].a}`);
  }
  check("G7", "setAllowText with 1, {}, [] or null is rejected and does not change the setting", nonBool.filter((x) => /^(1|\{\}|\[\]|null)->/.test(x)).every((x) => x.endsWith("->0")), nonBool.join("  "));
} finally {
  for (const name of Object.keys(triggers)) await f.db.execute(`drop trigger if exists ${name}`).catch(() => {});
}
finish();
