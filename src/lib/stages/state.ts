import type { Candidate } from "@/lib/db/schema";
import type { StageState } from "./types";

// design-v2 D2: a session's state is DERIVED when read. No timer, cron or maintenance run ever writes planned/open/missed.

export type EffectiveInput = Pick<Candidate, "status" | "decision" | "cancelledAt" | "openAt" | "closeAt">;
export type EffectiveApp = { status: "active" | "rejected" | "shortlisted" | "closed"; deletedAt: Date | null } | null;

const DECISION_STATE = { proceed: "advanced", hold: "held", reject: "rejected", shortlist: "shortlisted" } as const;

/**
 * The state of one session at `now`. `predecessorProceeded` is true for stage 0 and for a stage whose live previous stage
 * was proceeded. A session with no application (an older build's row) is a plain one-stage session.
 */
export function effectiveState(s: EffectiveInput, app: EffectiveApp, predecessorProceeded: boolean, now: Date): StageState {
  if (s.cancelledAt) return "cancelled";
  if (s.status === "invited" && app && (app.status === "rejected" || app.deletedAt)) return "cancelled";
  if (s.decision) return DECISION_STATE[s.decision];
  if (s.status === "completed") return "completed";
  if (s.status === "started") return "started";
  if (s.closeAt && s.closeAt.getTime() <= now.getTime()) return "missed";
  if (s.openAt && s.openAt.getTime() > now.getTime()) return "planned";
  return predecessorProceeded ? "open" : "planned";
}
