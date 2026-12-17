import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applications, type Candidate } from "@/lib/db/schema";
import { STAGES_NOTICE_REV } from "@/lib/env";
import { recordingNoticeSuffix, sessionRecords } from "@/lib/recording/availability";
import { effectiveMeetingNoticeVersion, effectiveNoticeVersion } from "@/lib/processors";

// The notice a candidate sees depends on the session's application (approved wording R9): an application with more than one
// stage shows the stage block, so its consent is stored under its own version and the other variant is refused.

export const STAGES_NOTICE_SUFFIX = `#stages.${STAGES_NOTICE_REV}`;

type Plan = { stages: readonly unknown[] | null } | null | undefined;

/** True when the application has more than one stage. A missing application (a legacy row) or a single stage is not. */
export const isMultiStagePlan = (app: Plan): boolean => Boolean(app?.stages && app.stages.length > 1);

/**
 * The version for a session of this kind: today's effective value, then the recording suffix when the AI interview is
 * recorded, then the stage suffix when the application is multi-stage (last, so `endsWith(STAGES_NOTICE_SUFFIX)` holds).
 */
export function noticeVersionOf(kind: Candidate["kind"], multiStage: boolean, recorded = false): string {
  const base = kind === "meeting" ? effectiveMeetingNoticeVersion() : effectiveNoticeVersion();
  const rec = kind === "ai" && recorded ? recordingNoticeSuffix() : "";
  return `${base}${rec}${multiStage ? STAGES_NOTICE_SUFFIX : ""}`;
}

/**
 * The notice version the server expects for this session. The page sends it, and the start route, the meeting consent
 * route and `importBlocked` compare against it. Single-stage, combined and legacy sessions that are not recorded (a meeting,
 * or a server not ready to record) get exactly today's value.
 */
export async function noticeVersionFor(db: Db, candidate: Pick<Candidate, "applicationId" | "kind">): Promise<string> {
  const recorded = sessionRecords(candidate.kind);
  if (!candidate.applicationId) return noticeVersionOf(candidate.kind, false, recorded);
  const [app] = await db.select({ stages: applications.stages }).from(applications).where(eq(applications.id, candidate.applicationId));
  return noticeVersionOf(candidate.kind, isMultiStagePlan(app), recorded);
}
