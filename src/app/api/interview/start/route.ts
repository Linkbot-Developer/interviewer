import { cookies } from "next/headers";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { NOTICE_VERSION, interviewsEnabled, servedOverHttps } from "@/lib/env";
import { readJson } from "@/lib/http";
import { ACCEPT_BARE_NOTICE_VERSION, clientNoticeMatches, effectiveNoticeVersion } from "@/lib/processors";
import { failedAttemptLimit } from "@/lib/rate-limit";
import { initialState } from "@/lib/interview/state";
import { CANDIDATE_COOKIE, consumeInvite, findByToken, sessionCookieValue } from "@/lib/invite";
import { sessionRecords } from "@/lib/recording/availability";
import { noticeVersionFor, STAGES_NOTICE_SUFFIX } from "@/lib/stages/notice";

const body = z.object({ token: z.string().min(20).max(100), consent: z.literal(true), mode: z.literal("voice"), noticeVersion: z.string().min(1).max(60) });

const MESSAGES = {
  not_found: "This link is not valid.",
  deleted: "This link is not valid.",
  expired: "This link has expired. Ask the recruiter for a new one.",
  used: "This link has already been used. Ask the recruiter for a new one.",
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

  const db = await getDb();
  const found = await findByToken(db, parsed.data.token);
  const noticeVersion = found ? await noticeVersionFor(db, found) : effectiveNoticeVersion();
  const multiStage = noticeVersion.endsWith(STAGES_NOTICE_SUFFIX);
  if (!clientNoticeMatches(parsed.data.noticeVersion, noticeVersion, NOTICE_VERSION, ACCEPT_BARE_NOTICE_VERSION && !multiStage)) {
    return Response.json({ error: "The notice has changed. Reload the page and read it again." }, { status: 409 });
  }

  const recording = found && sessionRecords(found.kind) ? "on" : "off";
  const result = await consumeInvite(db, parsed.data.token, { state: initialState(), noticeVersion, recording });
  if (!result.ok) {
    if (result.reason === "not_open_yet") return Response.json({ error: "not_open_yet", openAt: result.openAt ?? null }, { status: 425 });
    if (result.reason === "closed" || result.reason === "cancelled" || result.reason === "busy") {
      return Response.json({ error: MESSAGES[result.reason] }, { status: result.reason === "busy" ? 409 : 410 });
    }
    return (await failedAttemptLimit(db, request.headers, "start", { direct: 300, perIp: 30 })) ?? Response.json({ error: MESSAGES[result.reason] }, { status: 410 });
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
    detail: `consent given (notice ${noticeVersion}); voice mode${recording === "on" ? "; recorded" : ""}${result.candidate.reopenedCount > 0 ? "; resumed after reopen" : ""}`,
  });
  return Response.json({ ok: true });
}
