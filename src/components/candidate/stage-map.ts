import type { CandidateConfig, Stage, StageInfo } from "./types";
import { stageMeetingPlatformLine } from "./wording";

/**
 * How many meeting platforms the erase text must name: 0 without a stage or a meeting stage. The server's count of distinct providers
 * (`meetingPlatformCount`) wins when it gives one; otherwise a meeting stage (`hasMeetingStage`) or this meeting page is one platform.
 */
export function meetingPlatforms(config: Pick<CandidateConfig, "stage" | "meeting">): number {
  if (!config.stage) return 0;
  const counted = config.stage.meetingPlatformCount;
  if (counted !== undefined && counted > 0) return counted;
  return config.stage.hasMeetingStage || config.meeting ? 1 : 0;
}

/** The R15.3 sentence for this link's erase confirmation and withdrawn page, or undefined when no stage is a meeting. */
export function platformLine(config: Pick<CandidateConfig, "stage" | "meeting" | "agencyName">): string | undefined {
  const n = meetingPlatforms(config);
  return n > 0 ? stageMeetingPlatformLine({ agency: config.agencyName, days: 0, contact: null }, n) : undefined;
}

/** The marker t77's `noticeVersionFor` adds to the version of a multi-stage application (approved R9). */
export const STAGE_VERSION_MARK = "#stages.";

/**
 * Fail closed (approved R9, r1 s2-f4 S1). A stage link may only start, or record meeting consent, under a version that carries the
 * stage marker. With none (the page could not compose it), the consent is never shown, so it can never be stored against the
 * single-stage text. A link with no stage context is always fine: it keeps today's version.
 */
export function stageVersionOk(config: Pick<CandidateConfig, "stage" | "noticeVersion" | "meeting">): boolean {
  if (!config.stage) return true;
  const version = config.meeting ? config.meeting.noticeVersion : config.noticeVersion;
  return version.includes(STAGE_VERSION_MARK);
}

/**
 * Which page a stage link shows, from the server's view of it (stages spec 2.10, approved R6).
 * No stage context (a combined or single-stage link) returns today's stage untouched. While the stage is `open`
 * the usual stage logic stands (lobby, room, link used or expired). Any other view replaces it, so the notice and the
 * consent checkbox are never reached before the stage is open. A finished stage link shows its closing page.
 * The page only reads this; it never records a decision (only the recruiter's actions do).
 */
export function applyStageView(stage: Stage, info: Pick<StageInfo, "view"> | undefined, endedReason: string | null): Stage {
  if (!info) return stage;
  switch (info.view) {
    case "open":
      return stage;
    case "done":
      // A finished session keeps its closing page whatever happened to the application afterwards (approved R5).
      return { kind: "closed", reason: endedReason };
    case "withdrawn":
      // An erased multi-stage application: every one of its links says so (approved R7).
      return { kind: "withdrawn" };
    case "not_open_yet":
    case "confirming":
    case "closed":
    case "cancelled":
      return { kind: "stage_state", view: info.view };
    default: {
      const never: never = info.view;
      return never;
    }
  }
}
