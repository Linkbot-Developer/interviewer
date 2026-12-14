// Wave 7: POST /api/interview/adjustment (candidate asks to type; flag only), the recruiter action setAllowText,
// and the new session signals on /api/interview/events (9 types, 600 cap).
//   node tests/security/10-wave7-adjustment-events.mjs     (server on :3312)
import { callAction, check, finish, fixture, raw, resetLimits, startInterview } from "./lib/http.mjs";

const f = await fixture();
const J = { "Content-Type": "application/json" };
const post = (p, cookie, body) => raw(p, { method: "POST", headers: { ...J, ...(cookie ? { Cookie: cookie } : {}) }, body: typeof body === "string" ? body : JSON.stringify(body) });
const sql = async (q, args = []) => (await f.db.execute({ sql: q, args })).rows;
const adjust = (token) => post("/api/interview/adjustment", undefined, { token });
const row = async (email) => (await sql("select id, status, allow_text a, adjustment_requested_at r, token_consumed_at c from candidates where email=?", [email]))[0];
const audits = async (id, action) => Number((await sql("select count(*) n from audit_log where candidate_id=? and action=?", [id, action]))[0].n);
const idOf = (s) => s.cookie.split("=")[1].split(".")[0];
await resetLimits();

// ---- A: the adjustment request -----------------------------------------------------------------------
const tok = await f.invite("Adjust Me", "adj@example.com", false);
const r1 = await adjust(tok);
const a1 = await row("adj@example.com");
const again = [];
for (let i = 0; i < 5; i++) again.push((await adjust(tok)).status);
const a1b = await row("adj@example.com");
check("A1", "a valid link can ask for an adjustment: 200, the flag is set, typing is NOT switched on, the link is not used up, and repeated asks write one audit row", r1.status === 200 && a1.r !== null && Number(a1.a) === 0 && a1.status === "invited" && a1.c === null && again.every((s) => s === 200) && (await audits(a1.id, "adjustment_requested")) === 1,
  `first ask ${r1.status}; flag set ${a1.r !== null}; allow_text ${a1.a}; status ${a1.status}; link consumed ${a1.c !== null}; 5 more asks ${again.join(",")}; audit rows ${await audits(a1.id, "adjustment_requested")}; timestamp unchanged by repeats ${String(a1.r) === String(a1b.r)}`);
const stillText = await startInterview(tok, "text");
check("A1b", "asking for an adjustment does not let the candidate type: start with mode text on that link is still 403", stillText.status === 403, `start text -> ${stillText.status}`);

const bad = {
  "unknown token (43 chars)": { token: "A".repeat(43) }, "too short (19 chars)": { token: "A".repeat(19) }, "too long (101 chars)": { token: "A".repeat(101) },
  "missing token": {}, "token is a number": { token: 12345678901234567890 }, "token is an array": { token: [tok] }, "token is an object": { token: { $ne: "x" } }, "null token": { token: null },
};
const badRes = {};
for (const [label, b] of Object.entries(bad)) badRes[label] = (await post("/api/interview/adjustment", undefined, b)).status;
const rawBad = [await post("/api/interview/adjustment", undefined, "{not json"), await post("/api/interview/adjustment", undefined, "[]"), await post("/api/interview/adjustment", undefined, "")];
const before = Number((await sql("select count(*) n from candidates where adjustment_requested_at is not null"))[0].n);
check("A2", "unknown, malformed and wrongly typed tokens and bodies are refused (400 or 410) with generic messages and set no flag", Object.values(badRes).every((s) => s === 400 || s === 410) && rawBad.every((r) => r.status === 400) && before === 1 && !rawBad.some((r) => /stack|at \/|SQLITE/.test(r.text)),
  `${JSON.stringify(badRes)}; raw bodies ${rawBad.map((r) => r.status)}; candidates with a flag: ${before} (only the one valid ask)`);

// states: used, expired, deleted
const tUsed = await f.invite("Adjust Used", "adjused@example.com", true);
await startInterview(tUsed, "text");
const tExp = await f.invite("Adjust Expired", "adjexp@example.com", false);
await f.db.execute({ sql: "update candidates set token_expires_at=? where email='adjexp@example.com'", args: [Date.now() - 3600_000] });
const tDel = await f.invite("Adjust Deleted", "adjdel@example.com", false);
await f.db.execute({ sql: "update candidates set deleted_at=? where email='adjdel@example.com'", args: [Date.now()] });
const st = { used: (await adjust(tUsed)).status, expired: (await adjust(tExp)).status, deleted: (await adjust(tDel)).status, unknown: (await adjust("B".repeat(43))).status };
const flags = [await row("adjused@example.com"), await row("adjexp@example.com"), await row("adjdel@example.com")];
const msgs = new Set([(await adjust(tUsed)).text, (await adjust(tExp)).text, (await adjust(tDel)).text, (await adjust("B".repeat(43))).text]);
check("A3", "a used, expired, deleted or unknown link cannot ask for an adjustment: all 410 with the same message, no flag set", Object.values(st).every((s) => s === 410) && flags.every((r) => r.r === null) && msgs.size === 1, `${JSON.stringify(st)}; distinct response bodies ${msgs.size}; flags set ${flags.filter((r) => r.r !== null).length}`);

// body size and rate
let n150 = 0;
const big = await (async () => {
  const body = new ReadableStream({ pull(c) { c.enqueue(Buffer.alloc(1024 * 1024, 0x61)); if (++n150 >= 150) c.close(); } });
  try { const r = await fetch("http://localhost:3312/api/interview/adjustment", { method: "POST", headers: J, body, duplex: "half", signal: AbortSignal.timeout(20000) }); return r.status; } catch (e) { return e.name; }
})();
check("A4", "a 150 MB body to the adjustment route is refused without being buffered (4xx)", typeof big === "number" && big >= 400 && big < 500, `status ${big}`);
await resetLimits();
const codes = {};
for (let b = 0; b < 6; b++) for (const r of await Promise.all(Array.from({ length: 25 }, (_, i) => adjust("C".repeat(30) + b + i)))) codes[r.status] = (codes[r.status] ?? 0) + 1;
const tLate = await f.invite("Adjust Late", "adjlate@example.com", false);
const late = await adjust(tLate);
check("A5", "150 guesses on the adjustment route are rate limited (some 429)", Boolean(codes[429]), `statuses ${JSON.stringify(codes)}`);
check("A5b", "after that flood a real candidate with a valid link can still ask for an adjustment (the flood is not a lock-out lever)", late.status === 200,
  `valid candidate right after the flood -> ${late.status} (the limit counts every request, not only failures, and the bucket is shared by every caller when no proxy is trusted)`);
await resetLimits();

// ---- S: setAllowText -------------------------------------------------------------------------------------
const tS = await f.invite("Allow Toggle", "toggle@example.com", false);
const s0 = await row("toggle@example.com");
await callAction("setAllowText", [s0.id, true], {});
const cand = await startInterview(await f.invite("Some Candidate", "some@example.com", false), "voice");
await callAction("setAllowText", [s0.id, true], { cookie: cand.cookie });
await callAction("setAllowText", [s0.id, true], { cookie: "rec_session=abc.def" });
const s1 = await row("toggle@example.com");
check("S1", "setAllowText refuses no session, a candidate session and a garbage cookie; nothing changes", Number(s1.a) === 0, `allow_text after: ${s1.a}`);
await callAction("setAllowText", [s0.id, true], { cookie: f.cookie });
const s2 = await row("toggle@example.com");
const typedStart = await startInterview(tS, "text");
check("S2", "control: a signed-in recruiter can allow typing on an invited link, it is audited, and the candidate can then start in text mode", Number(s2.a) === 1 && (await audits(s0.id, "typed_answers_allowed")) === 1 && typedStart.status === 200, `allow_text ${s2.a}; audit rows ${await audits(s0.id, "typed_answers_allowed")}; text start ${typedStart.status}`);
await callAction("setAllowText", [s0.id, false], { cookie: f.cookie });
const s3 = await row("toggle@example.com");
check("S3", "once the interview has started the setting is frozen (a recruiter cannot flip it mid-interview)", Number(s3.a) === 1 && s3.status === "started", `allow_text ${s3.a} after an attempt to switch it off; status ${s3.status}`);
await f.invite("Toggle Deleted", "toggledel@example.com", false);
const d = await row("toggledel@example.com");
await f.db.execute({ sql: "update candidates set deleted_at=? where id=?", args: [Date.now(), d.id] });
await callAction("setAllowText", [d.id, true], { cookie: f.cookie });
await callAction("setAllowText", ["no-such-id", true], { cookie: f.cookie });
check("S4", "setAllowText on a deleted or unknown candidate changes nothing", Number((await row("toggledel@example.com")).a) === 0, `deleted candidate allow_text ${(await row("toggledel@example.com")).a}`);
const odd = {};
let oi = 0;
for (const [label, v] of Object.entries({ "'false'": "false", "1": 1, "null": null, "{}": {}, "'0'": "0" })) {
  const email = `odd${oi++}@example.com`;
  await f.invite("Odd " + label, email, false);
  await callAction("setAllowText", [(await row(email)).id, v], { cookie: f.cookie });
  odd[label] = (await row(email)).a;
}
console.log(`        informational (recruiter-only argument, not validated at runtime): non-boolean values store allow_text as ${JSON.stringify(odd)}`);

// ---- E: events ------------------------------------------------------------------------------------------------
const tE = await f.invite("Events", "events@example.com", true);
const E = await startInterview(tE, "text");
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
const E2 = await startInterview(await f.invite("Events Two", "events2@example.com", true), "text");
const other = await post("/api/interview/events", E2.cookie, { type: "tab_hidden" });
check("E3b", "one candidate hitting the cap does not stop another candidate's signals", other.status === 200 && Number((await sql("select count(*) n from integrity_events where candidate_id=?", [idOf(E2)]))[0].n) === 1, `other candidate -> ${other.status}`);
await post("/api/interview/end", E.cookie, {});
const afterEnd = await post("/api/interview/events", E.cookie, { type: "paste", detail: "after end" });
const nAfter = Number((await sql("select count(*) n from integrity_events where candidate_id=? and detail='after end'", [eid]))[0].n);
check("E4", "signals sent after the interview has ended are accepted but not stored", afterEnd.status === 200 && nAfter === 0, `status ${afterEnd.status}, stored ${nAfter}`);

finish();
