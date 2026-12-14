// Wave 3: the rec_device cookie (forge / replay / exceed the guessing budget) and the heartbeat limit.
//   node tests/security/07-wave3-device-heartbeat.mjs      (server on :3312, TRUSTED_PROXY_HOPS unset)
// Oracle for "was this request treated as a known device?": with the shared login budget used up, a wrong
// password from a known device is CHECKED ("incorrect"), from anything else it is BLOCKED ("Too many attempts").
import { execSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { EMAIL, PASSWORD, check, finish, fixture, login, raw, resetLimits, startInterview } from "./lib/http.mjs";

const SECRET = "mission-test-secret-not-for-production-0001"; // the documented test secret; an attacker would not have it
const sign = (body, secret = SECRET) => createHmac("sha256", secret).update(body).digest("base64url");
const deviceOf = (r) => r.setCookies.find((c) => c.startsWith("rec_device="));
const deviceVal = (r) => deviceOf(r)?.split(";")[0].slice("rec_device=".length);
const verdict = (t) => (t.includes("Too many attempts") ? "blocked" : t.includes("incorrect") ? "checked" : "other:" + t.slice(0, 40));
const wrong = async (device) => verdict((await login(EMAIL, "wrong-" + Math.random(), device ? { Cookie: `rec_device=${device}` } : {})).text);

// ---- D1: issuing ---------------------------------------------------------------------
await resetLimits();
const ok = await login(EMAIL, PASSWORD);
const dev1 = deviceVal(ok);
const attrs = (deviceOf(ok) ?? "").toLowerCase();
check("D1", "a successful sign-in sets rec_device: id.signature, HttpOnly, SameSite=Lax, Path=/, Secure, Max-Age 180 days",
  Boolean(dev1) && /^[A-Za-z0-9_-]{16,64}\.[A-Za-z0-9_-]{43}$/.test(dev1) && attrs.includes("httponly") && attrs.includes("samesite=lax") && attrs.includes("path=/") && attrs.includes("secure") && attrs.includes("max-age=15552000"),
  (deviceOf(ok) ?? "none").replace(/=[^;]+/, "=<value>"));
const bad = await login(EMAIL, "wrong-password");
const anon = [await raw("/login"), await raw("/dashboard"), await raw("/api/health")];
check("D1b", "no rec_device is issued for a wrong password or to a visitor who has not signed in", !deviceOf(bad) && anon.every((r) => !r.setCookies.some((c) => c.startsWith("rec_device="))),
  `wrong-password response sets rec_device: ${Boolean(deviceOf(bad))}; /login, /dashboard, /api/health set it: ${anon.filter((r) => r.setCookies.some((c) => c.startsWith("rec_device="))).length}`);

// ---- D2: it grants no access ------------------------------------------------------------
const asDevice = await raw("/dashboard", { headers: { Cookie: `rec_device=${dev1}` } });
const asSession = await raw("/dashboard", { headers: { Cookie: `rec_session=${dev1}` } });
const sessAsDevice = await raw("/dashboard", { headers: { Cookie: `rec_device=${ok.cookie.split("=")[1]}` } });
check("D2", "a rec_device value grants no access: alone, or presented as rec_session, or a session value presented as rec_device", [asDevice, asSession, sessAsDevice].every((r) => r.status === 307),
  `/dashboard -> ${asDevice.status} ${asSession.status} ${sessAsDevice.status} (307 = sent to /login)`);

// ---- D3: forgery -------------------------------------------------------------------------
await resetLimits();
const flood = [];
for (let i = 0; i < 35; i++) flood.push(await wrong());
check("D3a", "oracle precondition: 35 anonymous wrong guesses use up the shared budget (blocked from attempt 31)", flood.slice(0, 30).every((v) => v === "checked") && flood.slice(30).every((v) => v === "blocked"), flood.map((v) => (v === "blocked" ? 1 : 0)).join(""));
check("D3b", "control: a genuine device cookie is still CHECKED while the shared budget is used up (the bypass works as designed)", (await wrong(dev1)) === "checked");
const id = dev1.slice(0, dev1.lastIndexOf("."));
const sig = dev1.slice(dev1.lastIndexOf(".") + 1);
const flip = (s) => s.slice(0, -1) + (s.endsWith("A") ? "B" : "A");
const forged = {
  "random id, random signature": `${"Q".repeat(24)}.${"z".repeat(43)}`,
  "real id, last signature char flipped": `${id}.${flip(sig)}`,
  "real id, truncated signature": `${id}.${sig.slice(0, 20)}`,
  "real id, empty signature": `${id}.`,
  "real id, no signature": id,
  "other id, real signature": `${"R".repeat(24)}.${sig}`,
  "real id with one character changed": `${id.slice(0, 5)}${id[5] === "a" ? "b" : "a"}${id.slice(6)}.${sig}`,
  "signed with a different secret": `${id}.${sign(`device:${id}`, "x".repeat(40))}`,
  "signature over the bare id (no 'device:' prefix)": `${id}.${sign(id)}`,
  "signature of the session style (over base64url of the id)": `${id}.${sign(Buffer.from(id).toString("base64url"))}`,
  "id shorter than 16 characters": `shortid.${sign("device:shortid")}`,
  "id longer than 64 characters": `${"L".repeat(70)}.${sign(`device:${"L".repeat(70)}`)}`,
  "id containing a dot": `${id}.extra.${sig}`,
  "genuine value with a suffix": dev1 + "x",
  "genuine value, signature part doubled": `${id}.${sig}${sig}`,
};
const out = {};
for (const [label, v] of Object.entries(forged)) out[label] = await wrong(v);
const accepted = Object.entries(out).filter(([, v]) => v !== "blocked").map(([k, v]) => `${k} -> ${v}`);
check("D3", `${Object.keys(forged).length} forged or malformed device cookies are all treated as no device (blocked by the shared budget)`, accepted.length === 0, accepted.length ? accepted.join("; ") : "all blocked");
const neverIssued = `${"N".repeat(24)}.${sign(`device:${"N".repeat(24)}`)}`;
check("D3c", "note: a cookie correctly signed with the secret but never issued IS accepted (stateless; minting needs SESSION_SECRET; no server-side device list, so no revocation short of rotating the secret)", (await wrong(neverIssued)) === "checked", "accepted as a device = by design for a stateless marker");

// ---- D4: replay and the guessing budget --------------------------------------------------------
await resetLimits();
const seq = [];
for (let i = 0; i < 25; i++) seq.push(await wrong(dev1));
const checked1 = seq.filter((v) => v === "checked").length;
check("D4", "one device cookie replayed: only 10 wrong passwords are checked in 10 minutes, the rest blocked", checked1 === 10 && seq.slice(10).every((v) => v === "blocked"), `25 sequential wrong guesses: ${seq.map((v) => (v === "checked" ? 0 : 1)).join("")} (0 = checked, 1 = blocked)`);
await resetLimits();
const second = await login(EMAIL, PASSWORD);
const dev2 = deviceVal(second);
await resetLimits();
const par = await Promise.all(Array.from({ length: 60 }, () => wrong(dev2)));
const checkedPar = par.filter((v) => v === "checked").length;
check("D4b", "60 PARALLEL wrong guesses on one device cookie: at most 10 are checked (the budget is atomic)", checkedPar <= 10 && !par.some((v) => v.startsWith("other")), `checked ${checkedPar}, blocked ${par.filter((v) => v === "blocked").length}, other ${par.filter((v) => v.startsWith("other")).length}`);
check("D4c", "a new device cookie is only issued to a caller who knows the password (guessing cannot mint more budget)", Boolean(dev2) && dev2 !== dev1, "a second successful sign-in from a browser without the cookie got a different id");
await resetLimits();
const mixed = await Promise.all([wrong(dev1), wrong(dev1), wrong(dev2)]);
check("D4d", "device budgets are independent", mixed.every((v) => v === "checked"), mixed.join(","));
const withDev = await login(EMAIL, PASSWORD, { Cookie: `rec_device=${dev1}` });
check("D4e", "the correct password from a known device signs in and does not mint a second device cookie", Boolean(withDev.cookie) && !deviceOf(withDev), `status ${withDev.status}; new rec_device set: ${Boolean(deviceOf(withDev))}`);

// ---- H: heartbeat limit ------------------------------------------------------------------------
await resetLimits();
const f = await fixture();
const A = await startInterview(await f.invite("HB Alpha", "hba@example.com"));
const B = await startInterview(await f.invite("HB Bravo", "hbb@example.com"));
const hb = (cookie) => raw("/api/interview/heartbeat", { method: "POST", headers: { Cookie: cookie } });
const burst = [];
for (let i = 0; i < 25; i++) burst.push(await hb(A.cookie));
const codes = burst.map((r) => r.status);
check("H1", "25 heartbeats in a burst: the first 10 are answered, the rest get 429 with Retry-After", codes.slice(0, 10).every((c) => c === 200) && codes.slice(10).every((c) => c === 429) && burst[24].headers.get("retry-after") === "10", `statuses ${codes.join(",")}; Retry-After on the 429: ${burst[24].headers.get("retry-after")}`);
const bOk = await hb(B.cookie);
check("H2", "the limit is per session: a second candidate is unaffected while the first is limited", bOk.status === 200, "other candidate -> " + bOk.status);
const base = A.cookie.split("=")[1];
const variants = {
  "valid value + 'A'": base + "A", "valid value + 40 'A'": base + "A".repeat(40), "valid value + 100 'A'": base + "A".repeat(100),
  "one character percent-encoded": base.replace(/^(.{3})(.)/, (_, a, c) => a + "%" + c.charCodeAt(0).toString(16).padStart(2, "0")),
  "double-quoted value": `"${base}"`, "value + ';'": base + ";", "leading space": " " + base,
};
const bypass = [];
for (const [label, v] of Object.entries(variants)) { const r = await hb(`iv_session=${v}`); if (r.status === 200) bypass.push(`${label} -> 200`); }
const still = await hb(A.cookie);
check("H3", `${Object.keys(variants).length} variants of the limited cookie never get a fresh budget (none answered 200) and the original stays limited`, bypass.length === 0 && still.status === 429, bypass.length ? bypass.join("; ") : `variants refused; original still ${still.status}`);
await new Promise((r) => setTimeout(r, 10_500));
const after = await hb(A.cookie);
const cadence = await Promise.all([1, 2, 3, 4].map(async (i) => { await new Promise((r) => setTimeout(r, i * 1000)); return (await hb(B.cookie)).status; }));
check("H4", "after the 10 s window the session is answered again, and a normal cadence (one call per second) is never limited", after.status === 200 && cadence.every((c) => c === 200), `after the window: ${after.status}; cadence: ${cadence.join(",")}`);
const rss = () => Math.round(Number(execSync("ps -o rss= -p $(lsof -tiTCP:3312 -sTCP:LISTEN | head -1)", { shell: "/bin/zsh" }).toString()) / 1024);
const r0 = rss();
const t0 = Date.now();
let n401 = 0;
for (let b = 0; b < 100; b++) {
  const rs = await Promise.all(Array.from({ length: 100 }, (_, i) => hb(`iv_session=junk${b}-${i}.${"x".repeat(43)}`)));
  n401 += rs.filter((r) => r.status === 401).length;
}
const ms = Date.now() - t0;
const lat = [];
for (let i = 0; i < 5; i++) { const t = Date.now(); await raw("/api/health"); lat.push(Date.now() - t); }
const rPeak = rss();
await new Promise((r) => setTimeout(r, 12_000)); // longer than the 10 s window: nothing the limiter keeps is still needed
const r1 = rss();
// RSS during a burst is dominated by ordinary request garbage (the same 10,000 GET /api/health grew it by a similar amount);
// what matters is that memory comes back once the window has passed.
check("H5", "10,000 heartbeats with distinct garbage cookies are refused (401), the server stays responsive and memory is not retained after the 10 s window", n401 === 10_000 && Math.max(...lat) < 500 && r1 - r0 < 120,
  `10,000 requests in ${ms} ms, ${n401} x 401; server RSS ${r0} -> ${rPeak} at peak -> ${r1} MB after 12 s idle; /api/health latency right after: ${lat.join(", ")} ms`);

finish();
