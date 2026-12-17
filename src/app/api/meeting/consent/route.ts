import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { getDb, type Db } from "@/lib/db";
import { candidates, type Candidate } from "@/lib/db/schema";
import { readJson } from "@/lib/http";
import { findByToken } from "@/lib/invite";
import { cancelStagesFrom, isMultiStage, refusalFor, stageOpenSql } from "@/lib/stages/links";
import { cancelInvitations } from "@/lib/meetings/calendar";
import { logError } from "@/lib/log";
import { MEETING_NOTICE_VERSION } from "@/lib/meetings/import";
import { ACCEPT_BARE_NOTICE_VERSION, clientNoticeMatches } from "@/lib/processors";
import { failedAttemptLimit } from "@/lib/rate-limit";
import { deleteCandidateData, recomputeRetention } from "@/lib/retention";
import { noticeVersionFor, STAGES_NOTICE_SUFFIX } from "@/lib/stages/notice";

const body = z.object({ token: z.string().min(20).max(100), choice: z.enum(["agree", "decline"]), noticeVersion: z.string().max(60) });

const linkInvalid = () => Response.json({ error: "This link is not valid or has expired. Ask the recruiter for a new one." }, { status: 410 });

async function agree(db: Db, found: Candidate, now: Date, clientNoticeVersion: string): Promise<Response> {
  const why = await refusalFor(db, found, now, { checkToken: false });
  if (why?.reason === "not_open_yet") return Response.json({ error: "not_open_yet", openAt: why.openAt ?? null }, { status: 425 });
  if (why) return linkInvalid();
  const noticeVersion = await noticeVersionFor(db, found);
  const multiStage = noticeVersion.endsWith(STAGES_NOTICE_SUFFIX);
  if (!clientNoticeMatches(clientNoticeVersion, noticeVersion, MEETING_NOTICE_VERSION, ACCEPT_BARE_NOTICE_VERSION && !multiStage)) {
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

/** Declines consent, or withdraws it if given: deletes imported transcript data, and in a multi-stage application ends the stages from this one on. */
async function decline(db: Db, found: Candidate, now: Date): Promise<Response> {
  const multi = await isMultiStage(db, found);
  const withdrawing = !!found.consentAt;
  const [declined] = await db
    .update(candidates)
    .set({ consentAt: null, consentDeclinedAt: now, ...(multi && withdrawing ? { consentWithdrawnAt: now } : {}) })
    .where(and(eq(candidates.id, found.id), isNull(candidates.deletedAt)))
    .returning({ importedAt: candidates.transcriptImportedAt });
  if (!declined) return Response.json({ ok: true, state: "deleted" });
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
}

/** A meeting interview's candidate agrees to, or declines, transcript processing. */
export async function POST(request: Request) {
  const parsed = body.safeParse(await readJson(request, 2_000));
  if (!parsed.success) return Response.json({ error: "Choose to agree or decline." }, { status: 400 });
  try {
    const db = await getDb();
    const found = await findByToken(db, parsed.data.token);
    const now = new Date();
    const expired = Boolean(found && found.tokenExpiresAt.getTime() <= now.getTime());
    if (!found || found.deletedAt || found.kind !== "meeting" || (expired && (parsed.data.choice === "agree" || !found.consentAt))) {
      return (await failedAttemptLimit(db, request.headers, "meeting", { direct: 300, perIp: 30 })) ?? linkInvalid();
    }
    return parsed.data.choice === "agree" ? await agree(db, found, now, parsed.data.noticeVersion) : await decline(db, found, now);
  } catch (error) {
    logError("meeting.consent", error);
    return Response.json({ error: "Could not save your choice just now. Please try again." }, { status: 500 });
  }
}
