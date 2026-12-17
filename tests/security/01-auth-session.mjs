// Attack list items 1, 3, 9: recruiter auth on every action/route, cookie forgery,
// logout invalidation, login limiter bypass, cookie flags and security headers.
//   node tests/security/01-auth-session.mjs      (server on :3312, see brief.md)
// FAIL = a confirmed hole. PASS = checked and sound.
import { createHmac } from "node:crypto";
import { EMAIL, PASSWORD, actionIds, callAction, check, finish, fixture, login, raw, recruiterCookie, resetLimits } from "./lib/http.mjs";

await resetLimits(); // my own test DB: start every run with empty limiter counters
const f = await fixture();
const token = await f.invite("Victim Candidate", "victim@example.com");
const candId = (await f.db.execute({ sql: "select id from candidates where job_id=? limit 1", args: [f.jobId] })).rows[0].id;
const snapshot = async () => JSON.stringify((await f.db.execute({
  sql: "select (select count(*) from candidates) c, (select count(*) from jobs) j, (select count(*) from audit_log) a, (select status from jobs where id=?) s, (select decision from candidates where id=?) d, (select deleted_at from candidates where id=?) x, (select token_hash from candidates where id=?) t, (select note from candidates where id=?) n, (select retention_days from settings) r",
  args: [f.jobId, candId, candId, candId, candId],
})).rows[0]);

// ---- 1. every server action, no session -------------------------------------
{
  const before = await snapshot();
  const ids = actionIds();
  const calls = {
    unpublishJob: [f.jobId], regenerateInviteAction: [candId], deleteCandidate: [candId], setDecision: [candId, "reject"],
    createInviteAction: [f.jobId, { name: "Intruder", email: "i@example.com" }], saveGuide: [f.jobId, {}, false],
    requestAssessment: [candId], runPurge: [], setReviewerScore: [candId, "x", "$undefined"], saveNote: [candId, "$undefined"],
    saveSettings: [null, "$undefined"], createJob: [null, "$undefined"],
  };
  const odd = [];
  for (const [name, args] of Object.entries(calls)) {
    if (!ids[name]) { odd.push(name + ":missing-from-manifest"); continue; }
    for (const p of ["/", "/login", "/dashboard"]) {
      const r = await callAction(name, args, { path: p });
      // A call that ran as the recruiter answers text/x-component with x-action-revalidated; a gated one answers "{}" or a redirect.
      const gated = (r.headers.get("x-action-redirect") ?? "").startsWith("/login") || r.text.trim() === "{}";
      if (!gated || r.headers.get("x-action-revalidated")) odd.push(`${name}@${p}:${r.status}:${r.text.slice(0, 40)}`);
    }
  }
  const after = await snapshot();
  check("A1", "all 12 recruiter server actions refuse a call with no session (id called at /, /login, /dashboard)", odd.length === 0, odd.join(" "));
  check("A1b", "no state changed by the unauthenticated action calls", before === after, before === after ? "" : `${before} -> ${after}`);
  // Control: the same kind of call WITH a session does run at "/" (actions are reachable at any path, so the proxy matcher is not what protects them).
  const ctl = await callAction("regenerateInviteAction", [candId], { cookie: f.cookie, path: "/" });
  const link = /\/i\/([A-Za-z0-9_-]{20,})/.exec(ctl.text);
  check("A1c", "control: the same action with a session executes (so A1/A1b are not vacuous); note it ran at path '/', outside the proxy matcher", Boolean(link), `status ${ctl.status}`);
}

// ---- 1b. proxy / route bypass attempts --------------------------------------
{
  const paths = ["/dashboard", "/dashboard/", "//dashboard", "/dashboard/../dashboard", "/%64ashboard", "/dashboard/audit", "/dashboard/settings?_rsc=1", `/dashboard/candidates/${candId}`, `/api/jobs/${f.jobId}/export`, `/api/jobs/${f.jobId}/export/`];
  const bad = [];
  for (const p of paths) for (const h of [{}, { "x-middleware-subrequest": "src/proxy:src/proxy:src/proxy:src/proxy:src/proxy", RSC: "1" }, { "x-forwarded-host": "localhost", "x-nextjs-data": "1" }]) {
    const r = await raw(p, { headers: h });
    const ok = r.status === 401 || r.status === 404 || ((r.status === 307 || r.status === 308 || r.status === 303) && ((r.headers.get("location") ?? "").includes("/login") || r.status === 308));
    // Leak markers are page content, not titles: the audit subtitle and its entries section id (src/app/dashboard/audit/page.tsx), and the seeded candidate's name.
    const leaked = r.text.includes("Who viewed, scored or decided") || r.text.includes('id="entries"') || r.text.includes("Victim Candidate");
    if (!ok || leaked) bad.push(`${p} ${JSON.stringify(h).slice(0, 30)} -> ${r.status}`);
  }
  check("A2", "dashboard pages and CSV export are unreachable without a session (path tricks, x-middleware-subrequest, RSC headers)", bad.length === 0, bad.join("; "));
}

// ---- 3. cookie forgery / tampering / expiry ----------------------------------
{
  const good = f.cookie; // a real, server-issued session
  const [, val] = good.split("=");
  const [body, mac] = val.split(".");
  const signedWith = (s) => { const b = Buffer.from(JSON.stringify({ e: EMAIL, x: Date.now() + 1e7 })).toString("base64url"); return `rec_session=${b}.${createHmac("sha256", s).update(b).digest("base64url")}`; };
  const variants = {
    "wrong secret": signedWith("not-the-secret"),
    "empty secret": signedWith(""),
    "mac stripped": `rec_session=${body}.`,
    "payload tampered (email swapped), old mac": `rec_session=${Buffer.from(JSON.stringify({ e: "admin@evil.test", x: Date.now() + 1e7 })).toString("base64url")}.${mac}`,
    "expired (signed)": recruiterCookie(EMAIL, Date.now() - 13 * 3600e3),
    "validly signed with the right secret but never issued (no server-side session)": recruiterCookie(),
    "no mac at all": `rec_session=${Buffer.from(JSON.stringify({ e: EMAIL, x: Date.now() + 1e7 })).toString("base64url")}`,
  };
  const bad = [];
  for (const [name, c] of Object.entries(variants)) {
    const r = await raw("/dashboard", { headers: { Cookie: c } });
    if (r.status === 200) bad.push(name);
  }
  check("S1", "forged, tampered, unsigned and expired recruiter cookies are all rejected", bad.length === 0, bad.join("; "));
  const ctl = await raw("/dashboard", { headers: { Cookie: good } });
  check("S1c", "control: a correctly signed cookie is accepted (test is not vacuous)", ctl.status === 200);
}

// ---- 3b. logout invalidation -------------------------------------------------
{
  const l = await login(EMAIL, PASSWORD, { "x-forwarded-for": "198.51.100.77" });
  check("S2a", "real login works and sets rec_session", Boolean(l.cookie), `status ${l.status}`);
  const stolen = l.cookie;
  const out = await callAction("logout", [], { cookie: stolen, path: "/dashboard" });
  const replay = await raw("/dashboard", { headers: { Cookie: stolen } });
  check("S2", "a session cookie stops working after the user signs out (server-side revocation)", Boolean(stolen) && replay.status !== 200,
    `logout -> ${out.status}; replaying the pre-logout cookie on /dashboard -> ${replay.status} (was 200 on the pre-fix build)`);
}

// ---- 3c. cookie flags --------------------------------------------------------
{
  const l = await login(EMAIL, PASSWORD, { "x-forwarded-for": "198.51.100.78" });
  const sc = (l.setCookies.find((c) => c.startsWith("rec_session=")) ?? "").toLowerCase();
  check("S3", "rec_session is HttpOnly; Secure; SameSite=Lax; Path=/ with a bounded Max-Age", ["httponly", "secure", "samesite=lax", "path=/", "max-age=43200"].every((x) => sc.includes(x)), sc.replace(/rec_session=[^;]+/, "rec_session=<redacted>"));
}

// ---- 3d. login limiter bypass ------------------------------------------------
{
  await resetLimits();
  // Wave 2 design: X-Forwarded-For is ignored unless TRUSTED_PROXY_HOPS is set; 30 attempts / 10 min overall.
  let blocked = 0;
  const seq = [];
  for (let i = 0; i < 40; i++) {
    const r = await login(EMAIL, "wrong-password-" + i, { "x-forwarded-for": `203.0.113.${i + 1}` });
    const b = r.text.includes("Too many attempts");
    seq.push(b ? 1 : 0);
    if (b) blocked++;
  }
  check("L1", "40 wrong-password logins, each with a different X-Forwarded-For, are throttled (cap 30 / 10 min overall)", blocked > 0, `blocked ${blocked}/40; first blocked at attempt ${seq.indexOf(1) + 1}`);
  check("L1c", "the spoofed header does not reset the budget: every attempt after the cap stays blocked", seq.slice(seq.indexOf(1)).every((x) => x === 1), seq.join(""));
}

// ---- 9. security headers -----------------------------------------------------
{
  const pages = { "/login": null, [`/i/${token}`]: null, "/dashboard": { Cookie: f.cookie } };
  const miss = new Set(); const leaks = new Set(); let csp = "";
  for (const [p, h] of Object.entries(pages)) {
    const r = await raw(p, { headers: h ?? {} });
    if (!r.headers.get("content-security-policy")) miss.add("Content-Security-Policy"); else csp = r.headers.get("content-security-policy");
    if (!r.headers.get("strict-transport-security")) miss.add("Strict-Transport-Security");
    if (r.headers.get("x-powered-by")) leaks.add("X-Powered-By: " + r.headers.get("x-powered-by"));
  }
  check("H1", "a Content-Security-Policy is served on login, candidate and dashboard pages", !miss.has("Content-Security-Policy"), csp.replace(/nonce-[^']+/, "nonce-<n>"));
  check("H1b", "the CSP forbids framing, plugins and foreign form targets and has no script 'unsafe-inline'/'unsafe-eval'", /frame-ancestors 'none'/.test(csp) && /object-src 'none'/.test(csp) && /form-action/.test(csp) && !/script-src[^;]*'unsafe-(inline|eval)'/.test(csp), csp.replace(/nonce-[^']+/, "nonce-<n>"));
  check("H2", "Strict-Transport-Security is served", !miss.has("Strict-Transport-Security"), "production cookies are Secure but nothing pins HTTPS");
  check("H3", "framework/version banner (X-Powered-By) is not sent", leaks.size === 0, [...leaks].join(", "));
  const api = await raw("/api/interview/state");
  check("H4", "API 401 bodies leak nothing (no stack, path or SQL)", api.status === 401 && !/at |\.ts|select |node_modules/i.test(api.text), api.text.slice(0, 80));
  const bad = await raw("/api/interview/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json" });
  check("H5", "malformed JSON gives a generic 400, no internals", bad.status === 400 && !/at |\.ts|SyntaxError|node_modules/.test(bad.text), bad.text.slice(0, 80));
  const maps = await raw("/_next/static/chunks/0t4357a-0dg6m.js.map");
  check("H6", "browser source maps are not served", maps.status === 404, "status " + maps.status);
}

// ---- 3e. Server Actions CSRF -------------------------------------------------
{
  const r = await callAction("setDecision", [candId, "reject"], { cookie: f.cookie, path: "/dashboard", headers: { Origin: "https://evil.example" } });
  const d = (await f.db.execute({ sql: "select decision from candidates where id=?", args: [candId] })).rows[0].decision;
  check("C1", "a recruiter server action called with a cross-origin Origin header is refused (CSRF)", d === null, `status ${r.status}, decision=${d}`);
}

finish();
