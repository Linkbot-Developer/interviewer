// Shared helpers for the plain-Node attack scripts in tests/security/.
// Target: a production server started on port 3312 (see .mission/prod-ready/brief.md).
// Only test credentials from the mission brief are used.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

export const BASE = process.env.APPSEC_BASE || "http://localhost:3312";
export const EMAIL = "qa@example.com";
export const PASSWORD = "mission-test-password-1";
const SECRET = process.env.APPSEC_SESSION_SECRET || "mission-test-secret-not-for-production-0001";

const root = path.resolve(import.meta.dirname, "../../..");

/** exportedName -> server action id, read from the production build manifest. */
export function actionIds() {
  const m = JSON.parse(readFileSync(path.join(root, (process.env.NEXT_DIST_DIR || ".next-wave8") + "/server/server-reference-manifest.json"), "utf8"));
  const out = {};
  for (const [id, v] of Object.entries(m.node)) out[v.exportedName] = id;
  return out;
}

/** A recruiter cookie signed with the (test-only) secret, i.e. what a stolen/replayed cookie looks like. */
export function recruiterCookie(email = EMAIL, now = Date.now(), ttlMs = 12 * 3600 * 1000) {
  const body = Buffer.from(JSON.stringify({ e: email, x: now + ttlMs })).toString("base64url");
  const mac = createHmac("sha256", SECRET).update(body).digest("base64url");
  return `rec_session=${body}.${mac}`;
}

export async function raw(pathname, { method = "GET", headers = {}, body, redirect = "manual", base = BASE } = {}) {
  const res = await fetch(base + pathname, { method, headers, body, redirect });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, setCookies: res.headers.getSetCookie?.() ?? [] };
}

/** Real login through the progressive-enhancement form (the same POST a browser without JS makes). */
export async function login(email, password, extraHeaders = {}, base = BASE) {
  const page = await raw("/login", { base });
  const fields = [...page.text.matchAll(/<input type="hidden" name="([^"]+)"(?: value="([^"]*)")?/g)];
  const form = new FormData();
  for (const [, name, value] of fields) form.append(name, (value ?? "").replace(/&quot;/g, '"'));
  form.append("email", email);
  form.append("password", password);
  const res = await fetch(base + "/login", { method: "POST", body: form, redirect: "manual", headers: extraHeaders });
  const text = await res.text();
  const setCookies = res.headers.getSetCookie?.() ?? [];
  const cookie = setCookies.map((c) => c.split(";")[0]).find((c) => c.startsWith("rec_session="));
  return { status: res.status, text, setCookies, cookie, location: res.headers.get("location") };
}

/** Calls a server action directly by id (JSON-encoded args; no FormData). */
export async function callAction(name, args, { cookie, path: p = "/", headers = {} } = {}) {
  const id = actionIds()[name];
  if (!id) throw new Error("unknown action " + name);
  return raw(p, {
    method: "POST",
    headers: { "Next-Action": id, "Content-Type": "text/plain;charset=UTF-8", Accept: "text/x-component", ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: JSON.stringify(args),
  });
}

export const results = [];
export function check(id, title, pass, detail = "") {
  results.push({ id, title, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${id}  ${title}${detail ? "\n        " + detail : ""}`);
}
export function finish() {
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

/** Posts a no-JS server-action form found on `pathname` (scrapes the hidden $ACTION_* inputs). */
export async function submitForm(pathname, cookie, fields, { formIndex = 0, headers = {} } = {}) {
  const page = await raw(pathname, { headers: { Cookie: cookie } });
  const firstField = Object.keys(fields)[0];
  const forms = page.text.split("<form").slice(1).filter((f) => f.includes("$ACTION_") && (!firstField || f.includes(`name="${firstField}"`)));
  const html = forms[formIndex];
  if (!html) throw new Error("no action form on " + pathname + " (status " + page.status + ")");
  const form = new FormData();
  for (const [, name, value] of html.matchAll(/<input type="hidden" name="(\$ACTION[^"]*)"(?: value="([^"]*)")?/g)) {
    form.append(name, (value ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  }
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await fetch(BASE + pathname, { method: "POST", body: form, redirect: "manual", headers: { Cookie: cookie, ...headers } });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers, location: res.headers.get("location") ?? res.headers.get("x-action-redirect") };
}

/** Direct read access to the SERVER's own test database (file:./data/appsec.db) for assertions. */
export async function db() {
  const { createClient } = await import(path.join(root, "node_modules/@libsql/client/lib-esm/node.js"));
  return createClient({ url: "file:" + path.join(root, "data/appsec.db") });
}

/** One real login per run of the suite, cached (the build limits logins to 30 / 10 min). */
export async function sessionCookie() {
  const { readFileSync, writeFileSync } = await import("node:fs");
  const file = path.join((await import("node:os")).tmpdir(), "appsec-session-cookie.json");
  try {
    const c = JSON.parse(readFileSync(file, "utf8")).cookie;
    if ((await raw("/dashboard", { headers: { Cookie: c } })).status === 200) return c;
  } catch {}
  const l = await login(EMAIL, PASSWORD);
  if (!l.cookie) throw new Error("login failed: " + l.status + " " + (l.text.match(/Too many[^<]*/)?.[0] ?? ""));
  writeFileSync(file, JSON.stringify({ cookie: l.cookie }));
  return l.cookie;
}

/** Wave 2: production builds refuse invites until Settings has a data-request contact. Sets it once. */
export async function ensureContact(cookie) {
  const c = await db();
  const cfg = (await c.execute("select agency_name, accent_color, retention_days, privacy_contact from settings where id=1")).rows[0];
  if (cfg.privacy_contact) return;
  await submitForm("/dashboard/settings", cookie, { agencyName: cfg.agency_name, accentColor: cfg.accent_color, retentionDays: String(cfg.retention_days), privacyContact: "privacy@appsec.example" });
}

/** Creates a published job and returns helpers to mint invites. Uses a forged-but-valid recruiter cookie. */
export async function fixture() {
  const cookie = await sessionCookie();
  await ensureContact(cookie);
  const r = await submitForm("/dashboard/jobs/new", cookie, {
    title: "AppSec Fixture Role",
    description: "We need an engineer who builds reliable services, reviews code carefully and works with product teams on delivery.",
    seniority: "Mid-level",
    lengthMinutes: "15",
    language: "en-US",
  });
  const jobPath = r.location;
  const jobId = /\/dashboard\/jobs\/([^/?#]+)/.exec(jobPath ?? "")?.[1];
  if (!jobId) throw new Error("createJob failed: " + r.status + " " + r.text.slice(0, 200));
  const c = await db();
  const row = (await c.execute({ sql: "select guide from jobs where id=?", args: [jobId] })).rows[0];
  const pub = await callAction("saveGuide", [jobId, JSON.parse(row.guide), true], { cookie });
  if (!pub.text.includes('"ok":true')) throw new Error("publish failed: " + pub.text.slice(0, 300));
  async function invite(name = "Test Candidate", email = "cand@example.com", allowText = true) {
    // wave 5: interviews are voice-only unless the recruiter ticks "Allow typed answers"; most checks drive the interview by typing
    const res = await callAction("createInviteAction", [jobId, { name, email, allowText }], { cookie });
    const token = /\/i\/([A-Za-z0-9_-]{20,})/.exec(res.text)?.[1];
    if (!token) throw new Error("invite failed: " + res.text.slice(0, 300));
    return token;
  }
  return { cookie, jobId, invite, db: c };
}

/** Starts an interview with a token; returns the iv_session cookie. */
export async function startInterview(token, mode = "text") {
  const res = await raw("/api/interview/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, consent: true, mode }),
  });
  const cookie = res.setCookies.map((c) => c.split(";")[0]).find((c) => c.startsWith("iv_session="));
  return { status: res.status, cookie, text: res.text, setCookies: res.setCookies };
}

/** Test setup on MY OWN database only: empties the persisted rate-limit counters so one phase cannot make the next trivially pass. */
export async function resetLimits() {
  const c = await db();
  await c.execute("delete from rate_limits");
}

/**
 * Saves a reviewer note by posting the candidate page's note form the way a browser without JavaScript does (what a
 * browser sends before hydration): scrape the hidden $ACTION_* fields, send Origin and Referer of the site, do not follow
 * the redirect. A hand-built Next-Action call cannot reproduce the browser's FormData encoding (it ran the action with
 * an empty form), so this is the form path whose result (note stored) is verified by 09.
 */
export async function saveNoteForm(cookie, candidateId, note) {
  const page = await raw(`/dashboard/candidates/${candidateId}`, { headers: { Cookie: cookie } });
  const at = page.text.indexOf('name="note"');
  const html = page.text.slice(page.text.lastIndexOf("<form", at), page.text.indexOf("</form>", at));
  const fd = new FormData();
  for (const [, n, v] of html.matchAll(/<input type="hidden" name="([^"]+)"(?: value="([^"]*)")?/g)) fd.append(n, (v ?? "").replace(/&quot;/g, '"'));
  fd.append("note", note);
  const res = await fetch(`${BASE}/dashboard/candidates/${candidateId}`, {
    method: "POST", body: fd, redirect: "manual", signal: AbortSignal.timeout(8000),
    headers: { Cookie: cookie, Origin: BASE, Referer: `${BASE}/dashboard/candidates/${candidateId}` },
  });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
