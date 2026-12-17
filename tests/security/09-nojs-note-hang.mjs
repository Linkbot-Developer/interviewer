// New in wave 3: the reviewer-note form became a useActionState form. Posting it WITHOUT JavaScript
// (progressive enhancement: what a browser sends when JS is off or has not hydrated yet) must not hang the server.
//   node tests/security/09-nojs-note-hang.mjs        (server on :3312)
// RUN THIS LAST (kept from wave 3, when it hung). If the server hangs (the finding), it stays hung at ~100 % CPU and must be killed:
// SIGTERM is not handled because the event loop never returns.
import { execSync } from "node:child_process";
import { actionIds, check, finish, fixture, raw, startInterview } from "./lib/http.mjs";

const f = await fixture();
const J = { "Content-Type": "application/json" };
const post = (p, c, b) => raw(p, { method: "POST", headers: { ...J, Cookie: c }, body: JSON.stringify(b) });
const alive = async () => { try { return (await fetch(`http://localhost:3312/api/health`, { signal: AbortSignal.timeout(3000) })).status === 200; } catch { return false; } };
const cpu = () => Number(execSync("ps -o %cpu= -p $(lsof -tiTCP:3312 -sTCP:LISTEN | head -1)", { shell: "/bin/zsh" }).toString());

const S = await startInterview(await f.invite("Nojs Probe", "nojs@example.com"));
await post("/api/interview/turn", S.cookie, { kind: "continue" });
await post("/api/interview/turn", S.cookie, { kind: "answer", text: "a plain answer with enough words to be a real answer", source: "voice" });
await post("/api/interview/end", S.cookie, {});
const id = S.cookie.split("=")[1].split(".")[0];
const page = await raw(`/dashboard/candidates/${id}`, { headers: { Cookie: f.cookie } });
const at = page.text.indexOf('name="note"');
const html = page.text.slice(page.text.lastIndexOf("<form", at), page.text.indexOf("</form>", at));
const hidden = [...html.matchAll(/<input type="hidden" name="([^"]+)"(?: value="([^"]*)")?/g)].map(([, n, v]) => [n, (v ?? "").replace(/&quot;/g, '"')]);
const body = () => { const fd = new FormData(); for (const [n, v] of hidden) fd.append(n, v); fd.append("note", "a plain reviewer note"); return fd; };
const send = async (target, headers) => {
  try { const r = await fetch("http://localhost:3312" + target, { method: "POST", body: body(), headers, redirect: "manual", signal: AbortSignal.timeout(8000) }); await r.text(); return String(r.status); }
  catch (e) { return e.name === "TimeoutError" ? "NO RESPONSE in 8 s" : e.name; }
};

// 1. a stranger cannot reach the action (this must stay true; it is why the hang is not an anonymous DoS)
const anonRoot = await send("/", {});
const anonPath = await send(`/dashboard/candidates/${id}`, {});
const stillUp = await alive();
check("N6a", "the no-JS note form posted WITHOUT a session is refused (409 / redirect) and leaves the server healthy", stillUp && anonRoot !== "NO RESPONSE in 8 s" && anonPath !== "NO RESPONSE in 8 s", `at / -> ${anonRoot}; at the candidate page -> ${anonPath}; health after: ${stillUp}`);

// 2. the hydrated-browser call path (Next-Action header) works
const fd = new FormData(); fd.append("0", JSON.stringify([id, "$K1"])); fd.append("1_note", "note via the JS call path");
const js = await fetch(`http://localhost:3312/dashboard/candidates/${id}`, { method: "POST", body: fd, headers: { "Next-Action": actionIds().saveNote, Accept: "text/x-component", Cookie: f.cookie }, signal: AbortSignal.timeout(8000) }).then((r) => r.status).catch((e) => e.name);
check("N6b", "a hand-built Next-Action call for the note action is answered and the server stays up (it cannot reproduce the browser's FormData encoding: the action ran with an empty form, so this does NOT show that the hydrated path saves)", js === 200 && (await alive()), `status ${js}; note stored by this call: ${(await f.db.execute({ sql: "select note from candidates where id=?", args: [id] })).rows[0].note === "note via the JS call path"}`);

// 3. the finding (wave 3 to 5: hang). Wave 7: plain form action that redirects. Send what a browser sends: Origin and Referer of the site.
const ORIGIN = "http://localhost:3312";
const noteOf = async () => (await f.db.execute({ sql: "select note from candidates where id=?", args: [id] })).rows[0].note;
const sendNote = async (label, headers) => {
  const text = `note via ${label}`;
  const fd = new FormData(); for (const [n, v] of hidden) fd.append(n, v); fd.append("note", text);
  const t = Date.now();
  let status, location;
  try { const r = await fetch(`${ORIGIN}/dashboard/candidates/${id}`, { method: "POST", body: fd, headers: { Cookie: f.cookie, ...headers }, redirect: "manual", signal: AbortSignal.timeout(8000) }); await r.text(); status = String(r.status); location = r.headers.get("location"); }
  catch (e) { status = e.name === "TimeoutError" ? "NO RESPONSE in 8 s" : e.name; }
  return { label, status, location, ms: Date.now() - t, saved: (await noteOf()) === text && status !== "NO RESPONSE in 8 s", up: await alive() };
};
const same = await sendNote("same Origin (what a browser sends)", { Origin: ORIGIN, Referer: `${ORIGIN}/dashboard/candidates/${id}` });
check("N6", "a signed-in recruiter submitting the note form without JavaScript (same Origin, as a browser sends) gets a redirect, the note is saved and the server stays healthy",
  same.status !== "NO RESPONSE in 8 s" && same.up && same.saved && /^30[1-8]$/.test(same.status), `status ${same.status} -> ${same.location} in ${same.ms} ms; note saved: ${same.saved}; /api/health afterwards: ${same.up ? "200" : "NO ANSWER (server stuck; kill -9 required, cpu " + cpu() + " %)"}`);
if (same.up) {
  const noOrigin = await sendNote("no Origin header", {});
  const nullOrigin = await sendNote("Origin null", { Origin: "null" });
  const evil = await sendNote("Origin evil.example", { Origin: "http://evil.example", Referer: "http://evil.example/x" });
  check("N6c", "a note form posted with a foreign Origin or Origin 'null' is refused and not saved (CSRF), and nothing hangs", !evil.saved && !nullOrigin.saved && evil.up && nullOrigin.up,
    `evil.example -> ${evil.status}, saved ${evil.saved}; null -> ${nullOrigin.status}, saved ${nullOrigin.saved}`);
  console.log(`        informational: no Origin header at all -> ${noOrigin.status}, saved ${noOrigin.saved} (non-browser client; the session cookie is still required)`);
  const hdr = (await raw("/login")).headers.get("referrer-policy");
  check("N6d", "Referrer-Policy is same-origin on pages (so browsers attach Origin to same-site form posts and send no Referer cross-site)", hdr === "same-origin", `Referrer-Policy: ${hdr}`);
}
finish();
