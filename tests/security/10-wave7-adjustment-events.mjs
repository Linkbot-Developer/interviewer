// Wave 7: the session signals on /api/interview/events (9 types, 600 cap).
// The adjustment route and the setAllowText action this file once probed were removed with typed answers.
//   node tests/security/10-wave7-adjustment-events.mjs     (server on :3312)
import { check, finish, fixture, raw, resetLimits, startInterview } from "./lib/http.mjs";

const f = await fixture();
const J = { "Content-Type": "application/json" };
const post = (p, cookie, body) => raw(p, { method: "POST", headers: { ...J, ...(cookie ? { Cookie: cookie } : {}) }, body: typeof body === "string" ? body : JSON.stringify(body) });
const sql = async (q, args = []) => (await f.db.execute({ sql: q, args })).rows;
const idOf = (s) => s.cookie.split("=")[1].split(".")[0];
await resetLimits();

// ---- E: events ------------------------------------------------------------------------------------------------
const tE = await f.invite("Events", "events@example.com");
const E = await startInterview(tE);
const eid = idOf(E);
await post("/api/interview/turn", E.cookie, { kind: "continue" });
const types = ["tab_hidden", "window_blur", "paste", "copy", "shortcut", "typed_text", "extra_display", "long_silence", "camera_off"];
const resT = {};
for (const t of types) resT[t] = (await post("/api/interview/events", E.cookie, { type: t, detail: `<img src=x onerror=alert('${t}')>` })).status;
const stored = (await sql("select type from integrity_events where candidate_id=? order by id", [eid])).map((r) => r.type);
check("E1", "all 9 signal types are accepted and stored for a started candidate", types.every((t) => resT[t] === 200 && stored.includes(t)), `statuses ${JSON.stringify(resT)}; stored ${stored.length} rows`);
const badEv = [
  await post("/api/interview/events", E.cookie, { type: "admin" }), await post("/api/interview/events", E.cookie, { type: "typed_text", detail: "x".repeat(201) }),
  await post("/api/interview/events", E.cookie, { type: ["tab_hidden"] }), await post("/api/interview/events", E.cookie, {}), await post("/api/interview/events", E.cookie, "{bad"),
  await post("/api/interview/events", undefined, { type: "paste" }), await post("/api/interview/events", `iv_session=${eid}.${"x".repeat(43)}`, { type: "paste" }),
];
check("E2", "unknown type, 201-character detail, wrong types, bad JSON are 400; no cookie or a forged candidate cookie is 401", badEv.slice(0, 5).every((r) => r.status === 400) && badEv.slice(5).every((r) => r.status === 401), badEv.map((r) => r.status).join(","));
const have = Number((await sql("select count(*) n from integrity_events where candidate_id=?", [eid]))[0].n);
const t0 = Date.now();
for (let b = 0; b < 20; b++) await Promise.all(Array.from({ length: 50 }, () => post("/api/interview/events", E.cookie, { type: "tab_hidden" }).catch(() => null)));
const total = Number((await sql("select count(*) n from integrity_events where candidate_id=?", [eid]))[0].n);
check("E3", "1,000 more signals in 20 parallel bursts of 50: stored rows never exceed the 600 cap", total <= 600, `rows before ${have}; after 1,000 posts ${total} (${Date.now() - t0} ms)`);
const E2 = await startInterview(await f.invite("Events Two", "events2@example.com"));
const other = await post("/api/interview/events", E2.cookie, { type: "tab_hidden" });
check("E3b", "one candidate hitting the cap does not stop another candidate's signals", other.status === 200 && Number((await sql("select count(*) n from integrity_events where candidate_id=?", [idOf(E2)]))[0].n) === 1, `other candidate -> ${other.status}`);
await post("/api/interview/end", E.cookie, {});
const afterEnd = await post("/api/interview/events", E.cookie, { type: "paste", detail: "after end" });
const nAfter = Number((await sql("select count(*) n from integrity_events where candidate_id=? and detail='after end'", [eid]))[0].n);
check("E4", "signals sent after the interview has ended are accepted but not stored", afterEnd.status === 200 && nAfter === 0, `status ${afterEnd.status}, stored ${nAfter}`);

finish();
