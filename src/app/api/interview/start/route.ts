import { cookies } from "next/headers";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { NOTICE_VERSION, interviewsEnabled, servedOverHttps } from "@/lib/env";
import { clientIp, readJson } from "@/lib/http";
import { ACCEPT_BARE_NOTICE_VERSION, clientNoticeMatches, effectiveNoticeVersion } from "@/lib/processors";
import { withinLimit } from "@/lib/rate-limit";
import { initialState } from "@/lib/interview/state";
import { CANDIDATE_COOKIE, consumeInvite, findByToken, sessionCookieValue } from "@/lib/invite";
import { noticeVersionFor, sessionRecorded, STAGES_NOTICE_SUFFIX } from "@/lib/stages/notice";

// noticeVersion is the version of the notice the candidate was shown. Required: a start request without it would be stored as consent to whatever notice is current.
const body = z.object({ token: z.string().min(20).max(100), consent: z.literal(true), mode: z.enum(["voice", "text"]), noticeVersion: z.string().min(1).max(60) });

const MESSAGES = {
  not_found: "This link is not valid.",
  deleted: "This link is not valid.",
  expired: "This link has expired. Ask the recruiter for a new one.",
  used: "This link has already been used. Ask the recruiter for a new one.",
  // Generic on purpose: a cancelled stage gives no reason (never a rejection).
  cancelled: "This link is not valid.",
  closed: "This link is no longer open. Contact the recruiter if you need another time.",
  busy: "Another part of this interview is still open in a browser. Finish or close it first.",
} as const;

export async function POST(request: Request) {
  const parsed = body.safeParse(await readJson(request, 2_000));
  if (!parsed.success) return Response.json({ error: "Consent is required to start the interview." }, { status: 400 });
  if (!interviewsEnabled()) {
    return Response.json({ error: "Interviews are not available right now. Please contact the recruiter." }, { status: 503 });
  }

  // The consent was given on an older notice, or on the other variant (a multi-stage link needs the stage notice and a
  // single-stage link must not take it): nothing is consumed and the link stays usable.
  // The version stored with the consent is the server's own for this session (constant + hash of the processor list,
  // plus '#stages.<rev>' when the application has more than one stage), never the client's value.
  const db = await getDb();
  const found = await findByToken(db, parsed.data.token);
  const noticeVersion = found ? await noticeVersionFor(db, found) : effectiveNoticeVersion();
  // The stage notice is the multi-stage variant (decided by the application's plan, not by comparing strings with today's value).
  const multiStage = noticeVersion.endsWith(STAGES_NOTICE_SUFFIX);
  if (!clientNoticeMatches(parsed.data.noticeVersion, noticeVersion, NOTICE_VERSION, ACCEPT_BARE_NOTICE_VERSION && !multiStage)) {
    return Response.json({ error: "The notice has changed. Reload the page and read it again." }, { status: 409 });
  }

  // The version just checked already says whether the notice included recording, so the two always agree. Typed answers
  // (an adjustment) use no camera or microphone: nothing is recorded then.
  const recorded = found ? await sessionRecorded(db, found) : false;
  const recording = recorded && parsed.data.mode === "voice" ? "on" : "off";
  const result = await consumeInvite(db, parsed.data.token, { mode: parsed.data.mode, state: initialState(), noticeVersion, recording });
  if (!result.ok) {
    if (result.reason === "voice_only") {
      return Response.json({ error: "This interview is taken by voice. If you cannot answer by speaking, ask the recruiter for an adjustment." }, { status: 403 });
    }
    // A valid link that is not open yet (an early click on a scheduled stage, or a stage still waiting for the recruiter) is
    // not a failed guess: answer 425 with when it opens, and never count it, so a cohort starting at 09:00 behind one network
    // address cannot lock itself out.
    if (result.reason === "not_open_yet") return Response.json({ error: "not_open_yet", openAt: result.openAt ?? null }, { status: 425 });
    if (result.reason === "closed" || result.reason === "cancelled" || result.reason === "busy") {
      return Response.json({ error: MESSAGES[result.reason] }, { status: result.reason === "busy" ? 409 : 410 });
    }
    // Only failed attempts are counted, so a flood of bad tokens can never block
    // a candidate holding a valid link. Tokens are 256-bit; guessing is hopeless.
    const ip = clientIp(request.headers);
    const allowed = await withinLimit(db, `start:ip:${ip}`, ip === "direct" ? 300 : 30, 10 * 60 * 1000);
    if (!allowed) return Response.json({ error: "Too many attempts. Wait a few minutes and try again." }, { status: 429 });
    return Response.json({ error: MESSAGES[result.reason] }, { status: 410 });
  }

  (await cookies()).set(CANDIDATE_COOKIE, sessionCookieValue(result.candidate.id, result.sessionKey), {
    httpOnly: true,
    sameSite: "lax",
    secure: servedOverHttps(),
    path: "/",
    maxAge: 6 * 60 * 60,
  });
  await audit(db, {
    actor: "candidate",
    action: "interview_started",
    candidateId: result.candidate.id,
    jobId: result.candidate.jobId,
    detail: `consent given (notice ${noticeVersion}); ${parsed.data.mode} mode${recording === "on" ? "; recorded" : ""}${result.candidate.reopenedCount > 0 ? "; resumed after reopen" : ""}`,
  });
  return Response.json({ ok: true });
}
