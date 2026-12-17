import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, type Candidate } from "@/lib/db/schema";
import { STAGES_NOTICE_REV } from "@/lib/env";
import { recordingNoticeSuffix, sessionRecords } from "@/lib/recording/availability";
import { effectiveMeetingNoticeVersion, effectiveNoticeVersion } from "@/lib/processors";

export const STAGES_NOTICE_SUFFIX = `#stages.${STAGES_NOTICE_REV}`;

/**
 * The notice version of a session: the effective base version, then the recording suffix for a recorded AI interview,
 * then `STAGES_NOTICE_SUFFIX` last for a multi-stage application.
 */
export function noticeVersionOf(kind: Candidate["kind"], multiStage: boolean, recorded = false): string {
  const base = kind === "meeting" ? effectiveMeetingNoticeVersion() : effectiveNoticeVersion();
  const rec = kind === "ai" && recorded ? recordingNoticeSuffix() : "";
  return `${base}${rec}${multiStage ? STAGES_NOTICE_SUFFIX : ""}`;
}

/** The notice version the server expects a candidate to agree to for this session. */
export async function noticeVersionFor(db: Db, candidate: Pick<Candidate, "applicationId" | "kind">): Promise<string> {
  const recorded = sessionRecords(candidate.kind);
  if (!candidate.applicationId) return noticeVersionOf(candidate.kind, false, recorded);
  const [app] = await db.select({ stages: applications.stages }).from(applications).where(eq(applications.id, candidate.applicationId));
  return noticeVersionOf(candidate.kind, (app?.stages?.length ?? 0) > 1, recorded);
}
