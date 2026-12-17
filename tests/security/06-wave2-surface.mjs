// Wave 2: the surface that did not exist in wave 1, plus the overlapping-answer finding (wave-1 #9).
//   node tests/security/06-wave2-surface.mjs      (fixed build on :3312)
import { check, finish, fixture, raw, startInterview } from "./lib/http.mjs";

const f = await fixture();
const J = { "Content-Type": "application/json" };
const post = (p, cookie, body) => raw(p, { method: "POST", headers: { ...J, ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const sql = async (q, args = []) => (await f.db.execute({ sql: q, args })).rows;

const tA = await f.invite("Wave Alpha", "wa@example.com");
const tB = await f.invite("Wave Bravo", "wb@example.com");
const A = await startInterview(tA);
const B = await startInterview(tB);
const idOf = (c) => c.cookie.split("=")[1].split(".")[0];
const idA = idOf(A), idB = idOf(B);
await post("/api/interview/turn", A.cookie, { kind: "continue" });
await post("/api/interview/turn", B.cookie, { kind: "continue" });

// ---- new recruiter-only routes -------------------------------------------------------
{
  const paths = ["/api/audit/export", `/api/candidates/${idA}/export`, `/api/jobs/${f.jobId}/export`];
  const out = [];
  for (const p of paths) {
    for (const [label, h] of [["no cookie", {}], ["candidate cookie", { Cookie: A.cookie }], ["garbage cookie", { Cookie: "rec_session=abc.def" }]]) {
      const r = await raw(p, { headers: h });
      if (r.status !== 401 && r.status !== 307) out.push(`${p} (${label}) -> ${r.status}`);
    }
  }
  const ok = await raw(`/api/candidates/${idA}/export`, { headers: { Cookie: f.cookie } });
  check("N1", "audit export, candidate data export and job CSV refuse no cookie, a candidate cookie and a garbage cookie", out.length === 0, out.join("; "));
  check("N1c", "control: the same candidate export works for a signed-in recruiter", ok.status === 200 && ok.text.includes("Wave Alpha"), `status ${ok.status}`);
}

// ---- maintenance endpoint and health -------------------------------------------------
{
  const get = await raw("/api/cron/maintenance");
  const posts = await post("/api/cron/maintenance", undefined, {});
  const bad = await raw("/api/cron/maintenance", { method: "POST", headers: { Authorization: "Bearer guess" } });
  check("N2", "/api/cron/maintenance is not usable without CRON_SECRET (404 for GET, POST, and a guessed bearer)", [get.status, posts.status, bad.status].every((s) => s === 404), `${get.status} ${posts.status} ${bad.status}`);
  const h = await raw("/api/health");
  check("N3", "/api/health answers 200 with only {status:ok} (no config, version or paths)", h.status === 200 && h.text === '{"status":"ok"}', h.text);
}

// ---- withdraw ------------------------------------------------------------------------
{
  const noCookie = await post("/api/interview/withdraw");
  const recruiter = await post("/api/interview/withdraw", f.cookie);
  const forged = await post("/api/interview/withdraw", `iv_session=${idB}.${"x".repeat(43)}`);
  check("N4", "/api/interview/withdraw refuses no cookie, a recruiter cookie and a forged candidate cookie", [noCookie.status, recruiter.status, forged.status].every((s) => s === 401), `${noCookie.status} ${recruiter.status} ${forged.status}`);
  const before = (await sql("select count(*) n from turns where candidate_id=?", [idB]))[0].n;
  const w = await post("/api/interview/withdraw", A.cookie);
  const a = (await sql("select name, email, deleted_at from candidates where id=?", [idA]))[0];
  const nA = (await sql("select count(*) n from turns where candidate_id=?", [idA]))[0].n;
  const nB = (await sql("select count(*) n from turns where candidate_id=?", [idB]))[0].n;
  const dead = await raw("/api/interview/state", { headers: { Cookie: A.cookie } });
  check("N5", "a candidate's withdrawal deletes only their own data and kills their session", w.status === 200 && a.name === "Deleted candidate" && Number(nA) === 0 && Number(nB) === Number(before) && dead.status === 401,
    `withdraw ${w.status}; A name=${a.name}, A turns ${nA}; B turns ${before} -> ${nB}; A session afterwards ${dead.status}`);
  const exp = await raw(`/api/candidates/${idA}/export`, { headers: { Cookie: f.cookie } });
  check("N5b", "the data export of a withdrawn candidate is 404 (nothing left to hand out)", exp.status === 404, "status " + exp.status);
}

// ---- overlapping and stale answers (wave-1 finding 9) ----------------------------------
{
  const tC = await f.invite("Wave Charlie", "wc@example.com");
  const C = await startInterview(tC);
  await post("/api/interview/turn", C.cookie, { kind: "continue" });
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => post("/api/interview/turn", C.cookie, { kind: "answer", text: `parallel answer ${i} with a few words in it`, source: "voice", replyTo: 1 })));
  const turns = await sql("select seq, role from turns where candidate_id=? order by seq", [idOf(C)]);
  const roles = turns.map((t) => t.role[0]).join("");
  const ok = rs.filter((r) => r.status === 200).length;
  const conflict = rs.filter((r) => r.status === 409).length;
  check("R1", "8 parallel answers to one interviewer question: exactly one accepted, the rest 409, transcript alternates", ok === 1 && conflict === 7 && !/cc|ii/.test(roles),
    `statuses ${rs.map((r) => r.status).join(",")}; transcript ${roles}`);
  const stale = await post("/api/interview/turn", C.cookie, { kind: "answer", text: "an answer to a question that was already answered", source: "voice", replyTo: 1 });
  const tD = await f.invite("Wave Delta", "wd@example.com");
  const D = await startInterview(tD);
  await post("/api/interview/turn", D.cookie, { kind: "continue" });
  const rd = await Promise.all(Array.from({ length: 8 }, (_, i) => post("/api/interview/turn", D.cookie, { kind: "answer", text: `no-replyTo answer ${i} with a few words in it`, source: "voice" })));
  const rolesD = (await sql("select role from turns where candidate_id=? order by seq", [idOf(D)])).map((t) => t.role[0]).join("");
  check("R1c", "the same 8 parallel answers WITHOUT replyTo (an attacker simply omits it): only 200/409, no 5xx, transcript strictly alternates (demo replies are instant, so several may be served in turn)", rd.every((r) => r.status === 200 || r.status === 409) && !/cc|ii/.test(rolesD), `statuses ${rd.map((r) => r.status).join(",")}; transcript ${rolesD}`);
  check("R1b", "a second answer to the same, already-answered question (stale replyTo) gets 409", stale.status === 409, "status " + stale.status);
}

finish();
