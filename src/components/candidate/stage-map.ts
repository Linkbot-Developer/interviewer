import type { StageContext } from "@/lib/stages/types";
import type { CandidateConfig, Stage } from "./types";
import { stageMeetingPlatformLine } from "./wording";

const STAGE_VERSION_MARK = "#stages.";

/** How many meeting platforms the erase text names: the server's count when it gives one, else 1 for a meeting stage or page, else 0. */
export function meetingPlatforms(config: Pick<CandidateConfig, "stage" | "meeting">): number {
  if (!config.stage) return 0;
  const counted = config.stage.meetingPlatformCount;
  if (counted !== undefined && counted > 0) return counted;
  return config.stage.hasMeetingStage || config.meeting ? 1 : 0;
}

/** The platform sentence for the erase confirmation and the withdrawn page, or undefined when no stage is a meeting. */
export function platformLine(config: Pick<CandidateConfig, "stage" | "meeting" | "agencyName">): string | undefined {
  const n = meetingPlatforms(config);
  return n > 0 ? stageMeetingPlatformLine({ agency: config.agencyName, days: 0, contact: null }, n) : undefined;
}

/** Whether a stage link's notice version carries the stage marker. Links with no stage always pass. */
export function stageVersionOk(config: Pick<CandidateConfig, "stage" | "noticeVersion" | "meeting">): boolean {
  if (!config.stage) return true;
  const version = config.meeting ? config.meeting.noticeVersion : config.noticeVersion;
  return version.includes(STAGE_VERSION_MARK);
}

/** The page a stage link shows for the server's stage view. Links with no stage context, and open stages, keep `stage`. */
export function applyStageView(stage: Stage, info: Pick<StageContext, "view"> | undefined, endedReason: string | null): Stage {
  if (!info) return stage;
  switch (info.view) {
    case "open":
      return stage;
    case "done":
      return { kind: "closed", reason: endedReason };
    case "withdrawn":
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
