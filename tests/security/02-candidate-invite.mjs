// Attack list items 2, 5 (+ turn/event integrity from 4): candidate isolation, invite token
// handling, single-use race, cookie flags, concurrent-answer race, integrity-event cap.
//   node tests/security/02-candidate-invite.mjs      (server on :3312)
import { callAction, check, finish, fixture, raw, recruiterCookie, startInterview } from "./lib/http.mjs";

const f = await fixture();
const J = { "Content-Type": "application/json" };
const post = (p, cookie, body) => raw(p, { method: "POST", headers: { ...J, ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const idOf = async () => (await f.db.execute({ sql: "select id, token_hash, session_hash from candidates where job_id=?", args: [f.jobId] })).rows;

// ---- two candidates, both started ---------------------------------------------
const tA = await f.invite("Alice Alpha", "alice@example.com");
const tB = await f.invite("Bob Bravo", "bob@example.com");
const A = await startInterview(tA);
const B = await startInterview(tB);
const rows = await idOf();
const idA = rows.find((r) => r.session_hash && A.cookie.includes(r.id))?.id;
const idB = rows.find((r) => r.session_hash && B.cookie.includes(r.id))?.id;
await post("/api/interview/turn", A.cookie, { kind: "continue" });
await post("/api/interview/turn", A.cookie, { kind: "answer", text: "ALICE-SECRET-ANSWER I led the payments migration.", source: "voice" });
await post("/api/interview/turn", B.cookie, { kind: "continue" });

// ---- 2. candidate A reaching candidate B --------------------------------------
{
  const keyA = A.cookie.split(".").slice(1).join(".");
  const keyB = B.cookie.split(".").slice(1).join(".");
  const attempts = {
    "A's cookie id swapped to B's id": `iv_session=${idB}.${keyA}`,
    "B's id with random key": `iv_session=${idB}.${"x".repeat(43)}`,
    "B's id with empty key": `iv_session=${idB}.`,
    "B's id only": `iv_session=${idB}`,
    "A's id with B's key": `iv_session=${idA}.${keyB}`,
    "recruiter cookie in candidate slot": `iv_session=${recruiterCookie().split("=")[1]}`,
  };
  const leaked = [];
  for (const [name, c] of Object.entries(attempts)) {
    for (const p of ["/api/interview/state", "/api/interview/heartbeat"]) {
      const r = p.endsWith("state") ? await raw(p, { headers: { Cookie: c } }) : await post(p, c);
      if (r.status !== 401) leaked.push(`${name} ${p} -> ${r.status}`);
    }
    for (const p of ["/api/interview/turn", "/api/interview/events", "/api/interview/end", "/api/tts", "/api/stt", "/api/avatar/session"]) {
      const r = await post(p, c, p.endsWith("turn") ? { kind: "continue" } : p.endsWith("events") ? { type: "paste" } : {});
      if (r.status !== 401) leaked.push(`${name} ${p} -> ${r.status}`);
    }
  }
  check("I1", "no forged/swapped candidate cookie reaches another candidate's state, turns, events, end, tts, stt or avatar", leaked.length === 0, leaked.join("; "));
  const sa = JSON.parse((await raw("/api/interview/state", { headers: { Cookie: A.cookie } })).text);
  const sb = JSON.parse((await raw("/api/interview/state", { headers: { Cookie: B.cookie } })).text);
  check("I1b", "each candidate's own cookie returns only their own transcript", JSON.stringify(sa.turns).includes("ALICE-SECRET") && !JSON.stringify(sb.turns).includes("ALICE-SECRET"));
  const apiAsRecruiter = await raw("/api/interview/state", { headers: { Cookie: f.cookie } });
  const exportAsCandidate = await raw(`/api/jobs/${f.jobId}/export`, { headers: { Cookie: A.cookie } });
  const dashAsCandidate = await raw("/dashboard", { headers: { Cookie: A.cookie } });
  check("I1c", "a recruiter cookie is not a candidate session and a candidate cookie is not a recruiter session", apiAsRecruiter.status === 401 && exportAsCandidate.status === 401 && dashAsCandidate.status !== 200);
}

// ---- 5. invite tokens ---------------------------------------------------------
{
  const dbRows = await idOf();
  const hashes = dbRows.map((r) => r.token_hash);
  const sessionKeyA = A.cookie.split("=")[1].split(".").slice(1).join(".");
  const atRest = hashes.every((h) => /^[0-9a-f]{64}$/.test(h)) && !hashes.includes(tA) && !dbRows.some((r) => r.session_hash === sessionKeyA);
  check("T1", "tokens are 256-bit random (43 base64url chars) and only a SHA-256 hash is stored; session key stored hashed", tA.length >= 43 && atRest, `token length ${tA.length}`);

  const tR = await f.invite("Race Candidate", "race@example.com");
  const rs = await Promise.all(Array.from({ length: 25 }, () => startInterview(tR)));
  const wins = rs.filter((r) => r.status === 200).length;
  check("T2", "25 simultaneous start calls with one token produce exactly one interview session", wins === 1, `${wins} succeeded, statuses ${[...new Set(rs.map((r) => r.status))]}`);
  const again = await startInterview(tR);
  check("T3", "a consumed token cannot start a second session", again.status === 410, "status " + again.status);

  const stranger = await raw(`/i/${tR}`);
  const strangerText = stranger.text.replace(/<[^>]+>/g, " ");
  check("T4", "opening the used link in another browser does not resume the interview", stranger.status === 200 && /already been used|used/i.test(strangerText));

  const unk = await startInterview("A".repeat(43));
  const bad = await startInterview("short");
  check("T5", "unknown tokens are rejected with 410/400 and a generic message", unk.status === 410 && bad.status === 400 && !/Race|Alice|Bob/.test(unk.text), `${unk.status} ${unk.text}`);

  const tG = await f.invite("Regen Candidate", "regen@example.com");
  const gid = (await f.db.execute({ sql: "select id from candidates where job_id=? and name='Regen Candidate'", args: [f.jobId] })).rows[0].id;
  const rg = await callAction("regenerateInviteAction", [gid], { cookie: f.cookie });
  const newTok = /\/i\/([A-Za-z0-9_-]{20,})/.exec(rg.text)?.[1];
  const old = await startInterview(tG);
  check("T6", "regenerating an invite invalidates the previous link", Boolean(newTok) && old.status === 410, `old link -> ${old.status}`);

  const sc = (A.setCookies.find((c) => c.startsWith("iv_session=")) ?? "").toLowerCase();
  check("T7", "iv_session is HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age 6 h", ["httponly", "secure", "samesite=lax", "path=/", "max-age=21600"].every((x) => sc.includes(x)));

  await callAction("deleteCandidate", [idB], { cookie: f.cookie });
  const afterDel = await raw("/api/interview/state", { headers: { Cookie: B.cookie } });
  check("T8", "deleting a candidate kills their live session immediately", afterDel.status === 401, "status " + afterDel.status);
}

// ---- 4/8. turn and event integrity -------------------------------------------
{
  const tC = await f.invite("Concurrent Candidate", "conc@example.com");
  const C = await startInterview(tC);
  await post("/api/interview/turn", C.cookie, { kind: "continue" });
  const cid = C.cookie.split("=")[1].split(".")[0];
  for (let batch = 0; batch < 18; batch++) { // wave 7: cap is 600, so send 900
    await Promise.all(Array.from({ length: 50 }, () => post("/api/interview/events", C.cookie, { type: "paste", detail: "x".repeat(200) }).catch(() => null)));
  }
  const n = (await f.db.execute({ sql: "select count(*) n from integrity_events where candidate_id=?", args: [cid] })).rows[0].n;
  check("R2", "integrity-event storage is capped at 600 per candidate even under concurrency", Number(n) <= 600, `${n} rows stored from 900 posts (18 bursts of 50 parallel; cap 600)`);
  const bigText = await post("/api/interview/turn", C.cookie, { kind: "answer", text: "y".repeat(6001), source: "voice" });
  check("R3", "answers over 6000 characters are rejected", bigText.status === 400);
}

finish();
