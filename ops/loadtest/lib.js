// Shared helpers for the SRE load and failure scripts. Plain Node (>=20), no dependencies.
import { readFileSync, existsSync } from "node:fs";
import { execFileSync, execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASES = (process.env.LOAD_BASES || process.env.LOAD_BASE || "http://localhost:3314").split(",");
export const BASE = BASES[0];
let rr = 0;
/** Round-robins requests across LOAD_BASES (comma separated) to emulate a non-sticky load balancer. */
export const base = () => BASES[rr++ % BASES.length];
export const DB_FILE = process.env.LOAD_DB || path.join(ROOT, "data/sre-w3.db");
export const DIST_DIR = process.env.LOAD_DIST_DIR || ".next-wave3";
export const LOG_FILE = process.env.LOAD_LOG || path.join(ROOT, "ops/loadtest/server-w3.log");
export const ART_DIR = path.join(ROOT, ".mission/prod-ready/artifacts/wave3");
export const EMAIL = "qa@example.com";
export const PASSWORD = "mission-test-password-1";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const now = () => performance.now();

// ---------- tiny seeded RNG so runs are repeatable ----------
export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

const round = (n) => Math.round(n * 10) / 10;

// ---------- latency recorder ----------
export class Recorder {
  constructor() { this.m = new Map(); }
  add(label, ms, status, ok = true) {
    let e = this.m.get(label);
    if (!e) this.m.set(label, (e = { ms: [], errors: 0, status: {} }));
    e.ms.push(ms);
    e.status[status] = (e.status[status] || 0) + 1;
    if (!ok) e.errors += 1;
  }
  summary() {
    const out = {};
    for (const [label, e] of this.m) {
      const a = [...e.ms].sort((x, y) => x - y);
      const q = (p) => a[Math.min(a.length - 1, Math.max(0, Math.ceil((p / 100) * a.length) - 1))];
      out[label] = { count: a.length, p50: round(q(50)), p95: round(q(95)), p99: round(q(99)), max: round(a[a.length - 1]), errors: e.errors, status: e.status };
    }
    return out;
  }
}

// ---------- server action plumbing ----------
export function actionIds() {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, DIST_DIR, "server/server-reference-manifest.json"), "utf8"));
  const ids = {};
  for (const [id, v] of Object.entries(manifest.node || {})) ids[v.exportedName] = id;
  return ids;
}

/** Real login through the form protocol a browser without JS would use. Returns the Cookie header value. */
export async function recruiterLogin(rec) {
  const id = actionIds().login;
  const fd = new FormData();
  fd.append("$ACTION_REF_1", "");
  fd.append("$ACTION_1:0", JSON.stringify({ id, bound: "$@1" }));
  fd.append("$ACTION_1:1", "[null]");
  fd.append("$ACTION_KEY", "k-load-test");
  fd.append("email", EMAIL);
  fd.append("password", PASSWORD);
  const t = now();
  // The in-memory login limiter keys on X-Forwarded-For (or "local"); use a fresh key per run so repeated runs are not locked out.
  // Wave 2: X-Forwarded-For is ignored without TRUSTED_PROXY_HOPS and the limiter is 30 attempts / 10 min overall, so none is sent.
  const res = await fetch(`${base()}/login`, { method: "POST", body: fd, redirect: "manual" });
  rec?.add("POST /login (server action)", now() - t, res.status, res.status === 303);
  const sc = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("rec_session="));
  if (!sc) throw new Error(`login failed: HTTP ${res.status}`);
  return sc.split(";")[0];
}

/** Wave 2: production refuses invites until Settings has a data-request contact. Posts the Settings form once. */
export async function ensureSettings(cookie) {
  const id = actionIds().saveSettings;
  const fd = new FormData();
  fd.append("$ACTION_REF_1", "");
  fd.append("$ACTION_1:0", JSON.stringify({ id, bound: "$@1" }));
  fd.append("$ACTION_1:1", "[null]");
  fd.append("$ACTION_KEY", "k-load-test");
  fd.append("agencyName", "SRE Load Test");
  fd.append("accentColor", "#2f5bea");
  fd.append("retentionDays", process.env.LOAD_RETENTION_DAYS || "30");
  fd.append("privacyContact", "privacy@example.com");
  const res = await fetch(`${base()}/dashboard/settings`, { method: "POST", body: fd, headers: { Cookie: cookie }, redirect: "manual" });
  await res.text();
  return res.status;
}

/** Calls a plain (non-form) server action: body is the JSON array of arguments. Returns the decoded return value. */
export async function callAction(cookie, name, args, rec, label) {
  const id = actionIds()[name];
  const t = now();
  const res = await fetch(`${base()}/dashboard`, {
    method: "POST",
    headers: { "Next-Action": id, Accept: "text/x-component", "Content-Type": "text/plain;charset=UTF-8", Cookie: cookie },
    body: JSON.stringify(args),
    redirect: "manual",
  });
  const text = await res.text();
  // A thrown server action still answers HTTP 200; the body then carries an "E{digest}" line.
  const thrown = /^\d+:E\{/m.test(text) || /\nE\{"digest"/.test("\n" + text);
  rec?.add(label || `action ${name}`, now() - t, thrown ? "200+thrown" : res.status, res.status === 200 && !thrown);
  const line = text.split("\n").find((l) => l.startsWith("1:") && !l.startsWith("1:E"));
  if (thrown || !line) return { ok: false, thrown, raw: text.slice(0, 160), status: res.status };
  return JSON.parse(line.slice(2));
}

/** createJob via the progressive-enhancement form protocol. Returns the new job id. */
export async function createJob(cookie, fields, rec) {
  const id = actionIds().createJob;
  const fd = new FormData();
  fd.append("$ACTION_REF_1", "");
  fd.append("$ACTION_1:0", JSON.stringify({ id, bound: "$@1" }));
  fd.append("$ACTION_1:1", "[null]");
  fd.append("$ACTION_KEY", "k-load-test");
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const t = now();
  const res = await fetch(`${base()}/dashboard/jobs/new`, { method: "POST", body: fd, headers: { Cookie: cookie }, redirect: "manual" });
  rec?.add("POST createJob (server action)", now() - t, res.status, res.status === 303);
  const loc = res.headers.get("location") || "";
  const m = loc.match(/\/dashboard\/jobs\/([^/?]+)/);
  if (!m) throw new Error(`createJob failed: HTTP ${res.status} location=${loc}`);
  return m[1];
}

// ---------- sqlite (read-only) ----------
export function sql(query, db = DB_FILE) {
  return execFileSync("sqlite3", ["-readonly", "-json", db, query], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}
export function sqlRows(query, db = DB_FILE) {
  const out = sql(query, db);
  return out ? JSON.parse(out) : [];
}

// ---------- RSS / CPU sampler for the server process ----------
export function startSampler(pid, intervalMs = 1000) {
  const samples = [];
  const t0 = Date.now();
  const tick = () =>
    execFile("ps", ["-o", "rss=,pcpu=", "-p", String(pid)], (err, stdout) => {
      if (err) return;
      const [rss, cpu] = stdout.trim().split(/\s+/).map(Number);
      samples.push({ t: Math.round((Date.now() - t0) / 1000), rssMb: Math.round((rss / 1024) * 10) / 10, cpu });
    });
  tick();
  const h = setInterval(tick, intervalMs);
  return {
    samples,
    stop() {
      clearInterval(h);
      const rss = samples.map((s) => s.rssMb);
      const cpu = samples.map((s) => s.cpu);
      return {
        samples,
        rss: { start: rss[0], peak: Math.max(...rss), end: rss[rss.length - 1] },
        cpu: { avg: round(cpu.reduce((a, b) => a + b, 0) / cpu.length), peak: Math.max(...cpu) },
      };
    },
  };
}

export function serverPid() {
  const f = path.join(ROOT, "ops/loadtest/.server.pid");
  return existsSync(f) ? Number(readFileSync(f, "utf8").trim()) : null;
}

// ---------- candidate-side HTTP ----------
export const JOB_FIELDS = {
  title: "Senior Platform Engineer (load test)",
  description:
    "We are looking for a senior platform engineer to own our delivery pipeline and runtime reliability. You will design deployment tooling, run incident response, improve observability and mentor engineers across three product teams. Experience with distributed systems, SQL databases and on-call practices is expected.",
  seniority: "Senior",
  lengthMinutes: "30",
  language: "en-US",
};

export const ANSWERS = [
  "In my last role I owned the deployment pipeline for twelve services. I cut the median deploy time from forty minutes to nine by caching builds and parallelising the test stages.",
  "When a database failover caused errors, I declared the incident, paged the owner, rolled back the change and wrote the review. We added a runbook and an alert on replication lag afterwards.",
  "I prefer to measure first. I profiled the slow endpoint, found an N+1 query, fixed it and confirmed the p95 dropped from 800 ms to 120 ms before moving on.",
  "I mentor two engineers. We pair weekly, I review their designs early and I let them lead the next incident so they build confidence with support nearby.",
  "I disagreed with a teammate about a rewrite. We wrote down the risks, ran a small spike for two days and agreed to refactor in place, which shipped a month sooner.",
  "I would like to understand how on-call is shared and what the error budget policy looks like for the platform team.",
  "No, that covers everything for me. Thank you.",
];

export const cookieFromSetCookie = (res, name) => {
  const sc = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith(name + "="));
  return sc ? sc.split(";")[0] : null;
};

/** POST a turn and consume the NDJSON stream. Returns timing and the parsed events. */
export async function turn(cookie, body, rec, label = "POST /api/interview/turn") {
  const t0 = now();
  let res;
  try {
    res = await fetch(`${base()}/api/interview/turn`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(body),
    });
  } catch (e) {
    rec?.add(label, now() - t0, "ECONN", false);
    return { ok: false, status: "ECONN", error: String(e.cause?.code || e.message), events: [] };
  }
  const events = [];
  let ttfb = null;
  let streamError = null;
  if (res.status === 200 && res.body) {
    try {
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body) {
        if (ttfb === null) ttfb = now() - t0;
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const l = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (l) events.push(JSON.parse(l));
        }
      }
    } catch (e) {
      streamError = String(e.cause?.code || e.message);
    }
  } else {
    try { events.push(await res.json()); } catch { /* ignore */ }
  }
  const total = now() - t0;
  const end = events.find((e) => e.t === "end");
  const errEvent = events.find((e) => e.t === "error");
  const ok = res.status === 200 && !!end && !errEvent && !streamError;
  rec?.add(label, total, res.status, ok);
  if (ttfb !== null) rec?.add(label + " (time to first byte)", ttfb, res.status, true);
  return { ok, status: res.status, events, end, errEvent, streamError, ttfb, total, text: events.filter((e) => e.t === "d").map((e) => e.v).join("") };
}

export async function post(pathname, cookie, body, rec, label) {
  const t0 = now();
  try {
    const res = await fetch(`${base()}${pathname}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    rec?.add(label || `POST ${pathname}`, now() - t0, res.status, res.status === 200);
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, res };
  } catch (e) {
    rec?.add(label || `POST ${pathname}`, now() - t0, "ECONN", false);
    return { status: "ECONN", json: null, error: String(e.cause?.code || e.message) };
  }
}

export async function get(pathname, cookie, rec, label) {
  const t0 = now();
  try {
    const res = await fetch(`${base()}${pathname}`, { headers: cookie ? { Cookie: cookie } : {} });
    const text = await res.text();
    rec?.add(label || `GET ${pathname}`, now() - t0, res.status, res.status === 200);
    return { status: res.status, text };
  } catch (e) {
    rec?.add(label || `GET ${pathname}`, now() - t0, "ECONN", false);
    return { status: "ECONN", text: "", error: String(e.cause?.code || e.message) };
  }
}

// Wave 2: /api/interview/start is limited per client address (300 / 10 min shared by everyone when no proxy is trusted, 30 per address
// with TRUSTED_PROXY_HOPS). LOAD_XFF=1 gives every candidate its own address in X-Forwarded-For, as a real proxy would.
const xffFor = (token) => { let h = 0; for (const c of token) h = (h * 31 + c.charCodeAt(0)) >>> 0; return `10.${(h >> 16) & 255}.${(h >> 8) & 255}.${h & 255}`; };
export const startInterview = (token, mode) =>
  fetch(`${base()}/api/interview/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(process.env.LOAD_XFF ? { "X-Forwarded-For": xffFor(token) } : {}) },
    body: JSON.stringify({ token, consent: true, mode }),
  });

/** Creates a published job and N invites. Returns { jobId, tokens[] }. */
export async function setupJobAndInvites(cookie, n, rec, tag = "load", opts = {}) {
  await ensureSettings(cookie);
  let jobId;
  for (let attempt = 0; ; attempt++) {
    try { jobId = await createJob(cookie, { ...JOB_FIELDS, ...(opts.lengthMinutes ? { lengthMinutes: String(opts.lengthMinutes) } : {}), title: `${JOB_FIELDS.title} ${tag}` }, rec); break; }
    catch (e) { if (attempt >= 8) throw e; await sleep(200); }
  }
  const guideRow = sqlRows(`select guide from jobs where id='${jobId}'`)[0];
  const guide = JSON.parse(guideRow.guide);
  const pub = await callAction(cookie, "saveGuide", [jobId, guide, true], rec, "action saveGuide (publish)");
  if (!pub?.ok) throw new Error("publish failed: " + JSON.stringify(pub));
  const tokens = new Array(n);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < n; i = next++) {
      let r;
      for (let attempt = 0; attempt < 8; attempt++) {
        r = await callAction(cookie, "createInviteAction", [jobId, { name: `Load Candidate ${tag}${i}`, email: `load${tag}${i}@example.com`, ...(opts.timeFactors ? { timeFactor: opts.timeFactors[i] } : {}), allowText: opts.allowText ?? process.env.LOAD_ALLOW_TEXT !== "0" }], rec, "action createInvite");
        if (r?.ok) break;
        await sleep(100);
      }
      if (!r?.ok) throw new Error("invite failed: " + JSON.stringify(r));
      tokens[i] = r.link.split("/i/")[1];
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, n) }, worker));
  return { jobId, tokens };
}
