// Wave 3 / 5: the "Time allowance" input (timeFactor) and the voice-only rule (interviews are spoken; typed answers are refused).
//   node tests/security/08-wave3-timefactor-voiceonly.mjs     (server on :3312)
// T*: can a recruiter-side value be tampered with, or a candidate change their own allowance?
// V*: is a typed answer or a typed-mode start refused for every candidate?  (V3 is the "how far does it go" probe.)
import { callAction, check, finish, fixture, raw, startInterview } from "./lib/http.mjs";

const f = await fixture();
const J = { "Content-Type": "application/json" };
const post = (p, cookie, body) => raw(p, { method: "POST", headers: { ...J, Cookie: cookie }, body: JSON.stringify(body) });
const sql = async (q, args = []) => (await f.db.execute({ sql: q, args })).rows;
const count = async () => Number((await sql("select count(*) n from candidates where job_id=?", [f.jobId]))[0].n);
const tokenOf = (r) => /\/i\/([A-Za-z0-9_-]{20,})/.exec(r.text)?.[1];
const create = (input) => callAction("createInviteAction", [f.jobId, input], { cookie: f.cookie });
const idOf = (s) => s.cookie.split("=")[1].split(".")[0];
const candidateTurns = async (id) => Number((await sql("select count(*) n from turns where candidate_id=? and role='candidate'", [id]))[0].n);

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

// ---- T4: a candidate cannot change their own allowance -------------------------------------------------
const tVoice = await f.invite("Tamper Voice", "tv@example.com");
const V = await startInterview(tVoice);
const vid = idOf(V);
const factorOf = async (id) => (await sql("select time_factor t from candidates where id=?", [id]))[0].t;
const claims = { timeFactor: 200, time_factor: 200 };
await Promise.all([
  post("/api/interview/turn", V.cookie, { kind: "continue", ...claims }),
  post("/api/interview/events", V.cookie, { type: "paste", detail: "x", ...claims }),
  raw("/api/interview/heartbeat?timeFactor=200", { method: "POST", headers: { Cookie: V.cookie + "; timeFactor=200", "x-time-factor": "200" } }),
  raw(`/i/${tVoice}?timeFactor=200`, { headers: { Cookie: V.cookie } }),
  raw("/api/interview/state?timeFactor=200", { headers: { Cookie: V.cookie } }),
]);
const afterT4 = await factorOf(vid);
const tryType = await post("/api/interview/turn", V.cookie, { kind: "answer", text: "typed answer after tampering attempts", source: "text", timeFactor: 200 });
check("T4", "a candidate cannot change their own allowance: extra body fields, query strings, cookies and headers carrying timeFactor change nothing, and a typed answer sent along is still refused (400)", Number(afterT4) === 100 && tryType.status === 400,
  `after: time_factor ${afterT4}; typed answer with timeFactor:200 in the body -> ${tryType.status}`);
const candCall = await callAction("createInviteAction", [f.jobId, { name: "By Candidate", email: "bycand@example.com", timeFactor: 200 }], { cookie: V.cookie });
check("T4b", "a candidate session cannot create an invite with extra time (recruiter-only action)", Number((await sql("select count(*) n from candidates where email='bycand@example.com'"))[0].n) === 0, `status ${candCall.status}`);

// ---- T5: a renewed link keeps the allowance --------------------------------------------------------------
const r150 = await create({ name: "Keep 150", email: "keep150@example.com", timeFactor: 150 });
const keepId = (await sql("select id from candidates where email='keep150@example.com'"))[0].id;
await callAction("regenerateInviteAction", [keepId], { cookie: f.cookie });
const kept = await factorOf(keepId);
check("T5", "regenerating a link keeps the recruiter's time allowance (150); it cannot be used to change it", Number(kept) === 150 && Boolean(tokenOf(r150)), `after regenerate: time_factor ${kept}`);

// ---- V1: a typed-mode start is refused and leaves the link usable -------------------------------------------
const tV = await f.invite("Voice Only", "vo@example.com");
const txt = await startInterview(tV, "text");
const rowV = (await sql("select status, token_consumed_at c from candidates where email='vo@example.com'"))[0];
check("V1", "start with mode text is refused with 400 and does NOT consume the link", txt.status === 400 && !txt.cookie && rowV.status === "invited" && rowV.c === null, `status ${txt.status} ${txt.text.slice(0, 90)}; candidate ${rowV.status}, link consumed: ${rowV.c !== null}`);
const par = await Promise.all(Array.from({ length: 25 }, () => startInterview(tV, "text")));
const lim0 = (await sql("select coalesce(sum(count),0) n from rate_limits where key like 'start:ip:%'"))[0].n;
for (let n = 0; n < 20; n++) await startInterview(tV, "text");
const lim1 = (await sql("select coalesce(sum(count),0) n from rate_limits where key like 'start:ip:%'"))[0].n;
const voice = await startInterview(tV);
const voice2 = await startInterview(tV);
check("V1b", "25 parallel + 20 more typed-mode starts: all 400, the link still works once in voice mode (then 410), and the refusals do not eat the failed-attempt limiter", par.every((r) => r.status === 400) && voice.status === 200 && Boolean(voice.cookie) && voice2.status === 410 && Number(lim1) === Number(lim0),
  `parallel statuses ${[...new Set(par.map((r) => r.status))]}; voice start ${voice.status}, second voice start ${voice2.status}; limiter count ${lim0} -> ${lim1}`);

// ---- V2: a typed answer is refused for every candidate ------------------------------------------------------
const vId = idOf(voice);
await post("/api/interview/turn", voice.cookie, { kind: "continue" });
const typed = await post("/api/interview/turn", voice.cookie, { kind: "answer", text: "I would like to type this answer please", source: "text" });
const nTyped = await candidateTurns(vId);
check("V2", "a turn declared source 'text' is refused with 400 and nothing is stored", typed.status === 400 && nTyped === 0, `status ${typed.status} ${typed.text.slice(0, 80)}; candidate turns stored: ${nTyped}`);
// An invite made before typing was retired may still carry allow_text = 1. Set it directly on MY OWN test database: the flag must not matter.
const tLegacy = await f.invite("Legacy Typed", "legacy@example.com");
await f.db.execute("update candidates set allow_text=1 where email='legacy@example.com'");
const legacyPage = await raw(`/i/${tLegacy}`);
const legacyText = await startInterview(tLegacy, "text");
const L = await startInterview(tLegacy);
await post("/api/interview/turn", L.cookie, { kind: "continue" });
const legacyTyped = await post("/api/interview/turn", L.cookie, { kind: "answer", text: "typed answer from an invite made before typing was retired", source: "text" });
const nLegacy = await candidateTurns(idOf(L));
check("V2b", "an old invite with allow_text = 1 gets the same answer: typed-mode start 400, voice start 200, typed answer 400, nothing stored", legacyText.status === 400 && L.status === 200 && legacyTyped.status === 400 && nLegacy === 0,
  `typed-mode start ${legacyText.status}; voice start ${L.status}; typed answer ${legacyTyped.status}; candidate turns stored: ${nLegacy}`);

// ---- V3: how far does "the client declares the source" go? --------------------------------------------------
// A typed answer is refused outright (V2), so the only way left to send keyboard text is to declare it spoken.
// Without a receipt from /api/stt the server keeps such an answer as "device", never as "voice".  Each variant is a separate answer, in turn.
const typedText = "This sentence was typed on a keyboard and declared as spoken, and it is long enough to be a real answer.";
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
check("V3", "text declared as voice without a receipt is never stored as 'voice': it is refused, or kept as 'device' so the review shows the server did not transcribe it", kept2.every((r) => r.source === "device"),
  `${kept2.length} of ${probes.length} answers accepted and stored as ${[...new Set(kept2.map((r) => r.source))].join("/") || "none"}; integrity flags raised: ${flags.length}; ${verdicts.join(" | ")}`);
const outcome = await sql("select status from candidates where id=?", [vId]);
console.log(`        candidate status after the probes: ${outcome[0].status}; stored durations (ms): ${kept2.map((r) => r.d).join(",")}`);

// ---- V4: the page offers no typing ------------------------------------------------------------------------------
const page = await raw(`/i/${await f.invite("Page Voice", "pv@example.com")}`);
const leaks = [page, legacyPage].filter((p) => /allowText/.test(p.text)).length;
check("V4", "the candidate page carries no allowText setting, also for an old invite with allow_text = 1 (the UI cannot switch typing on)", page.status === 200 && legacyPage.status === 200 && leaks === 0, `pages that mention allowText: ${leaks} of 2`);

finish();
