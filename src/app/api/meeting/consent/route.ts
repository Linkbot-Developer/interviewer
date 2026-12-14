import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { candidates } from "@/lib/db/schema";
import { clientIp, readJson } from "@/lib/http";
import { findByToken } from "@/lib/invite";
import { cancelStagesFrom, isMultiStage, refusalFor, stageOpenSql } from "@/lib/stages/links";
import { cancelInvitations } from "@/lib/meetings/calendar";
import { logError } from "@/lib/log";
import { MEETING_NOTICE_VERSION } from "@/lib/meetings/import";
import { ACCEPT_BARE_NOTICE_VERSION, clientNoticeMatches, effectiveMeetingNoticeVersion } from "@/lib/processors";
import { withinLimit } from "@/lib/rate-limit";
import { deleteCandidateData, recomputeRetention } from "@/lib/retention";
import { noticeVersionFor, STAGES_NOTICE_SUFFIX } from "@/lib/stages/notice";

const body = z.object({ token: z.string().min(20).max(100), choice: z.enum(["agree", "decline"]), noticeVersion: z.string().max(60) });

/**
 * A meeting interview's candidate agrees to, or declines, transcript processing.
 * The link stays usable until it expires, so they can change their mind.
 * Declining after an import deletes their data, as withdrawal does for an AI interview.
 */
export async function POST(request: Request) {
  const parsed = body.safeParse(await readJson(request, 2_000));
  if (!parsed.success) return Response.json({ error: "Choose to agree or decline." }, { status: 400 });
  try {
    const db = await getDb();
    const found = await findByToken(db, parsed.data.token);
    const now = new Date();
    const expired = Boolean(found && found.tokenExpiresAt.getTime() <= now.getTime());
    // After the link expires a candidate can still withdraw an agreement (imports happen after the
    // meeting), but cannot newly agree.
    if (!found || found.deletedAt || found.kind !== "meeting" || (expired && (parsed.data.choice === "agree" || !found.consentAt))) {
      const ip = clientIp(request.headers);
      if (!(await withinLimit(db, `meeting:ip:${ip}`, ip === "direct" ? 300 : 30, 10 * 60 * 1000))) {
        return Response.json({ error: "Too many attempts. Wait a few minutes and try again." }, { status: 429 });
      }
      return Response.json({ error: "This link is not valid or has expired. Ask the recruiter for a new one." }, { status: 410 });
    }
    if (parsed.data.choice === "agree") {
      // Agreeing is an entry point like starting: not for a cancelled stage, a closed window, a stage that has not opened or
      // whose previous stage has not been proceeded. (Declining stays possible: it is the candidate's own right.)
      const why = await refusalFor(db, found, now, { checkToken: false });
      if (why?.reason === "not_open_yet") return Response.json({ error: "not_open_yet", openAt: why.openAt ?? null }, { status: 425 });
      if (why) return Response.json({ error: "This link is not valid or has expired. Ask the recruiter for a new one." }, { status: 410 });
      // What is stored is the server's version for this session (constant + hash of the processor list, plus '#stages.<rev>' for a
      // multi-stage application), whichever accepted form the page sent. The other variant is refused.
      const noticeVersion = await noticeVersionFor(db, found);
      const multiStage = noticeVersion.endsWith(STAGES_NOTICE_SUFFIX);
      if (!clientNoticeMatches(parsed.data.noticeVersion, noticeVersion, MEETING_NOTICE_VERSION, ACCEPT_BARE_NOTICE_VERSION && !multiStage)) {
        return Response.json({ error: "The notice has changed. Reload this page, read it again, then choose." }, { status: 409 });
      }
      const agreed = await db
        .update(candidates)
        .set({ consentAt: now, consentDeclinedAt: null, noticeVersion })
        .where(and(eq(candidates.id, found.id), isNull(candidates.deletedAt), stageOpenSql(now)))
        .returning({ id: candidates.id });
      if (agreed.length === 0) return Response.json({ error: "This link is not valid any more." }, { status: 410 });
      await audit(db, { actor: "candidate", action: "meeting_consent_given", candidateId: found.id, jobId: found.jobId, detail: `notice ${noticeVersion}` });
      return Response.json({ ok: true, state: "agreed" });
    }
    // Decline or withdraw, in one write that also tells us whether an import already happened
    // (an import running right now re-checks this flag after writing and removes its own rows).
    const multi = await isMultiStage(db, found);
    // Consent that had been given (agreed on this link before) and is now taken back is a WITHDRAWAL: it ends the stage.
    // A "no" before ever agreeing is only a decline: nothing ends, nothing is deleted, and the candidate may still agree here.
    const withdrawing = !!found.consentAt;
    const [declined] = await db
      .update(candidates)
      .set({ consentAt: null, consentDeclinedAt: now, ...(multi && withdrawing ? { consentWithdrawnAt: now } : {}) })
      .where(and(eq(candidates.id, found.id), isNull(candidates.deletedAt)))
      .returning({ importedAt: candidates.transcriptImportedAt });
    if (!declined) return Response.json({ ok: true, state: "deleted" });
    // In a multi-stage application a withdrawal ends this stage only: its transcript data goes, the stages after it are
    // cancelled, and the application (earlier stages, the decision record) stays. A single session is erased whole, as before.
    if (declined.importedAt) {
      await deleteCandidateData(db, found.id, "candidate", "transcript consent withdrawn by the candidate", true, { stageOnly: multi });
      return Response.json({ ok: true, state: "deleted" });
    }
    if (multi && withdrawing) {
      const cancelled = await cancelStagesFrom(db, found, now);
      for (const id of cancelled) await cancelInvitations(db, id, "candidate", { realId: true }).catch((error) => logError("meeting.consent.calendar", error));
      if (found.applicationId) await recomputeRetention(db, found.applicationId).catch((error) => logError("meeting.consent.retention", error));
    }
    await audit(db, { actor: "candidate", action: "meeting_consent_declined", candidateId: found.id, jobId: found.jobId });
    return Response.json({ ok: true, state: "declined" });
  } catch (error) {
    logError("meeting.consent", error);
    return Response.json({ error: "Could not save your choice just now. Please try again." }, { status: 500 });
  }
}
