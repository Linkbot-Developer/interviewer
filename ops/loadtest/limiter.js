// Wave 2 login limiter probe. Alternates wrong-password attempts between two server processes sharing one DB, each attempt with a
// different X-Forwarded-For, then tries the CORRECT password. Expect the DB-backed limiter to block across processes and ignore the spoofing.
// Usage: node ops/loadtest/limiter.js [urlA=http://localhost:3314] [urlB=http://localhost:3316]
import { actionIds } from "./lib.js";
async function login(base, xff, password) {
  const fd = new FormData();
  fd.append("$ACTION_REF_1", ""); fd.append("$ACTION_1:0", JSON.stringify({ id: actionIds().login, bound: "$@1" })); fd.append("$ACTION_1:1", "[null]"); fd.append("$ACTION_KEY", "k");
  fd.append("email", "qa@example.com"); fd.append("password", password);
  const res = await fetch(`${base}/login`, { method: "POST", body: fd, redirect: "manual", headers: xff ? { "X-Forwarded-For": xff } : {} });
  if (res.status === 303) return "signed-in";
  const t = await res.text();
  return /Too many attempts/.test(t) ? "BLOCKED" : /incorrect/.test(t) ? "wrong-password" : `other:${t.slice(0, 60)}`;
}
const A = process.argv[2] || "http://localhost:3314", B = process.argv[3] || "http://localhost:3316";
const seq = [];
for (let i = 0; i < 14; i++) seq.push(await login(i % 2 ? B : A, `203.0.113.${i + 1}${process.env.PROXY_APPENDS ? ", 192.0.2.77" : ""}`, "wrong-password-xx"));
console.log(`14 wrong passwords, alternating process A/B, a different spoofed X-Forwarded-For each${process.env.PROXY_APPENDS ? " (proxy-appended last entry fixed at 192.0.2.77)" : " (direct connection: the last entry is the spoofed one)"}:\n `, seq.join(", "));
console.log("then the CORRECT password on A:", await login(A, "198.51.100.9", "mission-test-password-1"));
console.log("then the CORRECT password on B:", await login(B, "198.51.100.10", "mission-test-password-1"));
