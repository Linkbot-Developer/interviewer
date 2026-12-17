import { and, asc, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { loadCandidate } from "@/lib/db/load";
import { applications, candidates, type Candidate } from "@/lib/db/schema";
import type { StageCtx } from "./machine";
import { effectiveState } from "./state";
import type { DecideOpts, StageState } from "./types";

export type Loaded = {
  row: Candidate;
  app: typeof applications.$inferSelect | null;
  live: Candidate[];
};

/** A session, its application and the application's live sessions by stage. Null when any of them is erased or missing. */
export async function loadSession(db: Db, candidateId: string): Promise<Loaded | null> {
  const row = await loadCandidate(db, candidateId);
  if (!row || row.deletedAt) return null;
  const app = row.applicationId ? ((await db.select().from(applications).where(eq(applications.id, row.applicationId)))[0] ?? null) : null;
  if (app?.deletedAt) return null;
  const live = row.applicationId ? await db.select().from(candidates).where(and(eq(candidates.applicationId, row.applicationId), isNull(candidates.cancelledAt), isNull(candidates.deletedAt))).orderBy(asc(candidates.stageIndex)) : [row];
  return { row, app, live };
}

/** The machine's state and context for a loaded session. */
export function contextFor(l: Loaded, opts: DecideOpts): { state: StageState; ctx: StageCtx } {
  const { row, app, live } = l;
  const stageCount = Math.max(app?.stages?.length ?? 1, new Set(live.map((c) => c.stageIndex)).size, 1);
  const predecessorProceeded = row.stageIndex === 0 || live.find((c) => c.stageIndex === row.stageIndex - 1)?.decision === "proceed";
  const next = live.find((c) => c.stageIndex === row.stageIndex + 1);
  const state = effectiveState(row, app, predecessorProceeded, new Date());
  const ctx: StageCtx = {
    mode: app?.mode ?? "combined",
    isFinal: row.stageIndex >= stageCount - 1,
    singleStage: stageCount === 1,
    kind: row.kind,
    predecessorProceeded,
    nextStageStarted: !!next && (next.status !== "invited" || !!next.tokenConsumedAt),
    interrupted: row.status === "completed" && (row.endedReason === "connection_lost" || row.endedReason === "time_limit"),
    acknowledged: opts.acknowledged,
    confirmed: opts.confirmed,
    applicationRejected: app ? app.status === "rejected" : false,
    applicationClosed: app ? app.status === "closed" : false,
    hasConsent: !!row.consentAt,
  };
  return { state, ctx };
}
