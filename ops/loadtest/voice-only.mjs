// Wave 5 scope change: interviews are voice only unless the recruiter ticks "Allow typed answers" on the invite.
// Checks the server side of that rule over HTTP. Usage: node ops/loadtest/voice-only.mjs   (server on LOAD_BASES / 3314)
import { writeFileSync } from "node:fs";
import path from "node:path";
import { ART_DIR, base, recruiterLogin, setupJobAndInvites, cookieFromSetCookie, turn, startInterview, get } from "./lib.js";
const cookie = await recruiterLogin();
const a = await setupJobAndInvites(cookie, 1, null, "vo-off", { allowText: false });
const b = await setupJobAndInvites(cookie, 1, null, "vo-on", { allowText: true });
const out = {};
const textStart = await startInterview(a.tokens[0], "text"); out.notAllowed_startText = { status: textStart.status, body: (await textStart.text()).slice(0, 160) };
out.notAllowed_lobbyStillOpens = (await get(`/i/${a.tokens[0]}`)).status;
const voiceStart = await startInterview(a.tokens[0], "voice"); const vc = cookieFromSetCookie(voiceStart, "iv_session"); out.notAllowed_startVoiceAfterRefusal = { status: voiceStart.status, cookie: !!vc }; await voiceStart.text();
const k = await turn(vc, { kind: "continue" }); out.notAllowed_kickoff = { status: k.status, ok: k.ok };
const t = await turn(vc, { kind: "answer", text: "typed answer", source: "text", durationMs: 0 }); out.notAllowed_turnSourceText = { status: t.status, body: t.events[0] };
const v = await turn(vc, { kind: "answer", text: "spoken answer", source: "voice", durationMs: 1000 }); out.notAllowed_turnSourceVoice = { status: v.status, ok: v.ok };
const s2 = await startInterview(b.tokens[0], "text"); const bc = cookieFromSetCookie(s2, "iv_session"); out.allowed_startText = { status: s2.status }; await s2.text();
await turn(bc, { kind: "continue" });
const t2 = await turn(bc, { kind: "answer", text: "typed answer", source: "text", durationMs: 0 }); out.allowed_turnSourceText = { status: t2.status, ok: t2.ok };
writeFileSync(path.join(ART_DIR, "sre-voice-only.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
