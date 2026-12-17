import type { Candidate } from "@/lib/db/schema";
import type { ApplicationStatus, StageState } from "./types";

type EffectiveInput = Pick<Candidate, "status" | "decision" | "cancelledAt" | "openAt" | "closeAt">;
type EffectiveApp = { status: ApplicationStatus; deletedAt: Date | null } | null;

const DECISION_STATE = { proceed: "advanced", hold: "held", reject: "rejected", shortlist: "shortlisted" } as const;

/**
 * The state of one session at `now`, derived from its row. `predecessorProceeded` is true for stage 0 and for a stage whose
 * live previous stage was proceeded. A session with no application is a plain one-stage session.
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
