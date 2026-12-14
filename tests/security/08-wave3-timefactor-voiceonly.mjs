// Wave 3 / 5: the "Time allowance" input (timeFactor) and the voice-only rule (allowText).
//   node tests/security/08-wave3-timefactor-voiceonly.mjs     (server on :3312)
// T*: can a recruiter-side value be tampered with, or a candidate change their own allowance?
// V*: can a voice-only candidate get typed text accepted?  (V3 is the "how far does it go" probe.)
import { callAction, check, finish, fixture, raw, startInterview } from "./lib/http.mjs";

const f = await fixture();
const J = { "Content-Type": "application/json" };
const post = (p, cookie, body) => raw(p, { method: "POST", headers: { ...J, Cookie: cookie }, body: JSON.stringify(body) });
const sql = async (q, args = []) => (await f.db.execute({ sql: q, args })).rows;
const count = async () => Number((await sql("select count(*) n from candidates where job_id=?", [f.jobId]))[0].n);
const tokenOf = (r) => /\/i\/([A-Za-z0-9_-]{20,})/.exec(r.text)?.[1];
const create = (input) => callAction("createInviteAction", [f.jobId, input], { cookie: f.cookie });
const idOf = (s) => s.cookie.split("=")[1].split(".")[0];

// ---- T1: the four allowed values are stored -------------------------------------------------------
const stored = {};
for (const tf of [100, 125, 150, 200]) {
  const r = await create({ name: `TF ${tf}`, email: `tf${tf}@example.com`, timeFactor: tf });
  stored[tf] = (await sql("select time_factor t from candidates where email=? ", [`tf${tf}@example.com`]))[0]?.t;
  if (!tokenOf(r)) stored[tf] = "no link";
}
check("T1", "the four list values (100, 125, 150, 200) are stored as given", Object.entries(stored).every(([k, v]) => Number(v) === Number(k)), JSON.stringify(stored));

// ---- T2: values outside the list ------------------------------------------------------------------
const bad = { "0": 0, "-50": -50, "1": 1, "99": 99, "101": 101, "175": 175, "201": 201, "1000": 1000, "99999": 99999, "1e9": 1e9, "null": null, "'abc'": "abc", "''": "", "[]": [], "{}": {}, "true": true, "false": false, "150.5": 150.5, "'150.5'": "150.5", "'-100'": "-100", "'200abc'": "200abc", "Infinity (JSON null)": Infinity };
const before = await count();
const seen = {};
let i = 0;
for (const [label, v] of Object.entries(bad)) {
  const r = await create({ name: "Tamper " + label, email: `tamper${i++}@example.com`, timeFactor: v });
  seen[r.status] = (seen[r.status] ?? 0) + 1;
}
const made = await sql("select name, time_factor t from candidates where job_id=? and name like 'Tamper %'", [f.jobId]);
check("T2", `${Object.keys(bad).length} out-of-list values (0, negatives, 99, 175, 1e9, strings, arrays, objects, booleans, decimals) create no invite`, made.length === 0 && (await count()) === before,
  `candidates created: ${made.length}${made.length ? " -> " + made.map((m) => `${m.name}=${m.t}`).join("; ") : ""}; action statuses ${JSON.stringify(seen)}`);
// strings that JavaScript coerces to a list value are accepted, but can only ever land on a list value
const coercible = { "'150'": "150", "'1e2'": "1e2", "'0x96'": "0x96", "[150]": [150], "' 200 '": " 200 ", "undefined": undefined };
let j = 0;
for (const [label, v] of Object.entries(coercible)) await create({ name: "Coerce " + label, email: `coerce${j++}@example.com`, timeFactor: v });
const co = await sql("select name, time_factor t from candidates where job_id=? and name like 'Coerce %'", [f.jobId]);
check("T2b", "values that coerce to a list value (e.g. '150', '1e2', [150]) are stored only as a list value", co.every((r) => [100, 125, 150, 200].includes(Number(r.t))), co.map((r) => `${r.name}=${r.t}`).join("; "));
const outside = (await sql("select count(*) n from candidates where time_factor not in (100,125,150,200)"))[0].n;
check("T2c", "no path stores a factor outside the list (column read across every candidate)", Number(outside) === 0, "rows outside the list: " + outside);

// ---- T3: allowText is a strict boolean ---------------------------------------------------------------
const nonBool = { "'true'": "true", "1": 1, "'on'": "on", "'1'": "1", "[]": [], "{}": {}, "null": null };
let k = 0;
for (const [label, v] of Object.entries(nonBool)) await create({ name: "Allow " + label, email: `allow${k++}@example.com`, allowText: v });
const al = await sql("select name, allow_text a from candidates where job_id=? and name like 'Allow %'", [f.jobId]);
check("T3", "allowText accepts only a real boolean: 'true', 1, 'on', '1', [], {} and null do not switch typing on", al.every((r) => Number(r.a) === 0), `created ${al.length} (allow_text values: ${al.map((r) => r.a).join(",") || "none"}; none may be 1)`);

// ---- T4: a candidate cannot change their own allowance -------------------------------------------------
const tVoice = await f.invite("Tamper Voice", "tv@example.com", false);
const V = await startInterview(tVoice, "voice");
const vid = idOf(V);
const rows = async (id) => (await sql("select time_factor t, allow_text a from candidates where id=?", [id]))[0];
const claims = { timeFactor: 200, allowText: true, time_factor: 200, allow_text: 1, mode: "text" };
await Promise.all([
  post("/api/interview/turn", V.cookie, { kind: "continue", ...claims }),
  post("/api/interview/events", V.cookie, { type: "paste", detail: "x", ...claims }),
  raw("/api/interview/heartbeat?timeFactor=200&allowText=1", { method: "POST", headers: { Cookie: V.cookie + "; timeFactor=200; allowText=1", "x-time-factor": "200" } }),
  raw(`/i/${tVoice}?timeFactor=200&allowText=true`, { headers: { Cookie: V.cookie } }),
  raw("/api/interview/state?timeFactor=200", { headers: { Cookie: V.cookie } }),
]);
const afterT4 = await rows(vid);
const tryType = await post("/api/interview/turn", V.cookie, { kind: "answer", text: "typed answer after tampering attempts", source: "text", allowText: true, timeFactor: 200 });
check("T4", "a candidate cannot change their own allowance: extra body fields, query strings, cookies and headers carrying timeFactor/allowText change nothing", Number(afterT4.t) === 100 && Number(afterT4.a) === 0 && tryType.status === 403,
  `after: time_factor ${afterT4.t}, allow_text ${afterT4.a}; typed answer with allowText:true in the body -> ${tryType.status}`);
const candCall = await callAction("createInviteAction", [f.jobId, { name: "By Candidate", email: "bycand@example.com", timeFactor: 200, allowText: true }], { cookie: V.cookie });
check("T4b", "a candidate session cannot create an invite with extra time or typing (recruiter-only action)", Number((await sql("select count(*) n from candidates where email='bycand@example.com'"))[0].n) === 0, `status ${candCall.status}`);

// ---- T5: a renewed link keeps the allowance --------------------------------------------------------------
const r150 = await create({ name: "Keep 150", email: "keep150@example.com", timeFactor: 150, allowText: true });
const keepId = (await sql("select id from candidates where email='keep150@example.com'"))[0].id;
await callAction("regenerateInviteAction", [keepId], { cookie: f.cookie });
const kept = await rows(keepId);
check("T5", "regenerating a link keeps the recruiter's choices (time allowance 150, typing allowed); it cannot be used to change them", Number(kept.t) === 150 && Number(kept.a) === 1 && Boolean(tokenOf(r150)), `after regenerate: time_factor ${kept.t}, allow_text ${kept.a}`);

// ---- V1/V2: the voice-only rule ----------------------------------------------------------------------------
const tV = await f.invite("Voice Only", "vo@example.com", false);
const txt = await startInterview(tV, "text");
const rowV = (await sql("select status, token_consumed_at c from candidates where email='vo@example.com'"))[0];
check("V1", "start with mode text on a voice-only link is refused with 403 and does NOT consume the link", txt.status === 403 && !txt.cookie && rowV.status === "invited" && rowV.c === null, `status ${txt.status} ${txt.text.slice(0, 90)}; candidate ${rowV.status}, link consumed: ${rowV.c !== null}`);
const par = await Promise.all(Array.from({ length: 25 }, () => startInterview(tV, "text")));
const lim0 = (await sql("select coalesce(sum(count),0) n from rate_limits where key like 'start:ip:%'"))[0].n;
for (let n = 0; n < 20; n++) await startInterview(tV, "text");
const lim1 = (await sql("select coalesce(sum(count),0) n from rate_limits where key like 'start:ip:%'"))[0].n;
const voice = await startInterview(tV, "voice");
const voice2 = await startInterview(tV, "voice");
check("V1b", "25 parallel + 20 more typed-mode starts: all 403, the link still works once in voice mode (then 410), and the refusals do not eat the failed-attempt limiter", par.every((r) => r.status === 403) && voice.status === 200 && Boolean(voice.cookie) && voice2.status === 410 && Number(lim1) === Number(lim0),
  `parallel statuses ${[...new Set(par.map((r) => r.status))]}; voice start ${voice.status}, second voice start ${voice2.status}; limiter count ${lim0} -> ${lim1}`);
const vId = idOf(voice);
await post("/api/interview/turn", voice.cookie, { kind: "continue" });
const typed = await post("/api/interview/turn", voice.cookie, { kind: "answer", text: "I would like to type this answer please", source: "text" });
const nTyped = (await sql("select count(*) n from turns where candidate_id=? and role='candidate'", [vId]))[0].n;
check("V2", "a turn declared source 'text' from a voice-only candidate is refused with 403 and nothing is stored", typed.status === 403 && Number(nTyped) === 0, `status ${typed.status} ${typed.text.slice(0, 80)}; candidate turns stored: ${nTyped}`);
const ctl = await f.invite("Typed Ok", "tok@example.com", true);
const T = await startInterview(ctl, "text");
await post("/api/interview/turn", T.cookie, { kind: "continue" });
const tOk = await post("/api/interview/turn", T.cookie, { kind: "answer", text: "typed answer from a candidate the recruiter allowed to type", source: "text" });
check("V2c", "control: the same typed answer from a candidate the recruiter allowed to type is accepted", T.status === 200 && tOk.status === 200, `start ${T.status}, answer ${tOk.status}`);

// ---- V3: how far does "the client declares the source" go? --------------------------------------------------
// The voice-only candidate types text and declares it as spoken.  Each variant is a separate answer, in turn.
const typedText = "This sentence was typed on a keyboard by someone who is not allowed to type, and it is long enough to be a real answer.";
const probes = [
  ["declared voice, no durationMs", { kind: "answer", text: typedText, source: "voice" }],
  ["declared voice, durationMs 1 (impossible for this much text)", { kind: "answer", text: typedText + " second", source: "voice", durationMs: 1 }],
  ["declared voice, durationMs 0", { kind: "answer", text: typedText + " third", source: "voice", durationMs: 0 }],
  ["declared voice, 5,900 typed characters", { kind: "answer", text: ("x".repeat(40) + " ").repeat(140).slice(0, 5900), source: "voice", durationMs: 2000 }],
  ["declared voice, markdown/code/emoji a speaker would never produce", { kind: "answer", text: "```js\nconsole.log('hi')\n``` **bold** 😀 → ∑", source: "voice", durationMs: 4000 }],
];
const verdicts = [];
for (const [label, body] of probes) {
  const r = await post("/api/interview/turn", voice.cookie, body);
  verdicts.push(`${label}: ${r.status}`);
}
const kept2 = await sql("select source, duration_ms d, length(text) len from turns where candidate_id=? and role='candidate' order by seq", [vId]);
const flags = await sql("select type from integrity_events where candidate_id=?", [vId]);
check("V3", "KNOWN LIMIT: typed text declared as voice is refused or flagged by the server", kept2.length === 0 || flags.length > 0,
  `${kept2.length} of ${probes.length} typed answers accepted and stored as ${[...new Set(kept2.map((r) => r.source))].join("/") || "none"}; integrity flags raised: ${flags.length}; ${verdicts.join(" | ")}`);
const outcome = await sql("select status from candidates where id=?", [vId]);
console.log(`        candidate status after the probes: ${outcome[0].status}; stored durations (ms): ${kept2.map((r) => r.d).join(",")}`);

// ---- V4: the page does not offer typing to a voice-only candidate ------------------------------------------------
const tPage = await f.invite("Page Voice", "pv@example.com", false);
const page = await raw(`/i/${tPage}`);
const pageT = await raw(`/i/${await f.invite("Page Typed", "pt@example.com", true)}`);
const off = /allowText\\?":false/.test(page.text);
const on = /allowText\\?":true/.test(pageT.text);
check("V4", "the candidate page for a voice-only link carries allowText:false, and for an allowed link allowText:true (UI follows the server)", off && on, `voice-only page allowText false: ${off}; allowed page allowText true: ${on}`);

finish();
