import { asc, eq } from "drizzle-orm";
import type { Db } from "../db";
import { applications, candidates, jobs, ratings, reports, type Rating } from "../db/schema";
import { hasStages } from "../stages/guide";
import { pushTo, type PairRow } from "./agreement";
import { reviewPagesLiveAt } from "./visibility";

export type TimedPair = PairRow & { at: Date; raters: string[] };

const person = (r: { raterUserId: string | null; raterEmail: string }) => r.raterUserId ?? `email:${r.raterEmail}`;

/** Each competency's latest rating per role from that role's earliest rater. `list` is oldest first. */
function latestByRaterOfRole(list: Rating[], role: Rating["role"]): { rater: string | undefined; byCompetency: Map<string, Rating> } {
  const earliest = list.find((r) => r.role === role);
  const rater = earliest && person(earliest);
  const byCompetency = new Map<string, Rating>();
  if (rater) for (const r of list) if (r.role === role && person(r) === rater) byCompetency.set(r.competencyId, r);
  return { rater, byCompetency };
}

/**
 * One row per person (application with stages, else interview) and competency, from ratings saved before the
 * rater saw AI numbers and after the review pages went live. The AI score is kept only for Assisted jobs.
 * Returns no rows and `gated: true` while the review pages' live time is unset.
 */
export async function collectPairs(
  db: Db,
  opts: { liveAt?: Date | null } = {},
): Promise<{ rows: TimedPair[]; raters: number; excludedAfterExposure: number; excludedBeforeLive: number; gated: boolean }> {
  const every = await db.select().from(ratings).orderBy(asc(ratings.createdAt), asc(ratings.id));
  const liveAt = "liveAt" in opts ? (opts.liveAt ?? null) : reviewPagesLiveAt();
  if (liveAt === null) return { rows: [], raters: 0, excludedAfterExposure: 0, excludedBeforeLive: every.length, gated: true };
  const all = every.filter((r) => r.createdAt.getTime() >= liveAt.getTime());
  const excludedBeforeLive = every.length - all.length;
  const sessions = await db.select({ id: candidates.id, applicationId: candidates.applicationId, stageIndex: candidates.stageIndex }).from(candidates);
  const staged = new Set((await db.select({ id: applications.id, mode: applications.mode, stages: applications.stages }).from(applications)).filter((a) => hasStages(a)).map((a) => a.id));
  const clusterOf = new Map(sessions.map((c) => [c.id, c.applicationId && staged.has(c.applicationId) ? c.applicationId : c.id]));
  const stageOf = new Map(sessions.map((c) => [c.id, c.stageIndex]));
  const assistedReports = await db
    .select({ candidateId: reports.candidateId, report: reports.report })
    .from(reports)
    .innerJoin(candidates, eq(candidates.id, reports.candidateId))
    .innerJoin(jobs, eq(jobs.id, candidates.jobId))
    .where(eq(jobs.reviewMode, "assisted"));
  const aiByCandidate = new Map(assistedReports.map((r) => [r.candidateId, new Map(r.report.competencies.map((c) => [c.competencyId, c.score]))]));
  const excludedAfterExposure = all.filter((r) => r.sawAiAt !== null).length;

  const blindByCandidate = new Map<string, Rating[]>();
  for (const r of all) if (r.sawAiAt === null) pushTo(blindByCandidate, r.candidateId, r);

  const rows: TimedPair[] = [];
  const ratersSeen = new Set<string>();
  const taken = new Set<string>();
  const ordered = [...blindByCandidate].sort(([a], [b]) => (stageOf.get(a) ?? 0) - (stageOf.get(b) ?? 0));
  for (const [candidateId, list] of ordered) {
    const first = latestByRaterOfRole(list, "first");
    const second = latestByRaterOfRole(list, "second");
    if (!first.rater) continue;
    const cluster = clusterOf.get(candidateId) ?? candidateId;
    for (const [competencyId, f] of first.byCompetency) {
      if (f.score === null) continue;
      if (taken.has(`${cluster}|${competencyId}`)) continue;
      taken.add(`${cluster}|${competencyId}`);
      const s = second.byCompetency.get(competencyId);
      const secondScore = s?.score ?? null;
      const secondRater = secondScore !== null ? second.rater : undefined;
      rows.push({
        candidate: cluster,
        competencyId,
        first: f.score,
        second: secondScore,
        ai: aiByCandidate.get(candidateId)?.get(competencyId) ?? null,
        at: new Date(secondScore === null ? f.createdAt.getTime() : Math.max(f.createdAt.getTime(), s!.createdAt.getTime())),
        raters: [first.rater, ...(secondRater ? [secondRater] : [])],
      });
      ratersSeen.add(first.rater);
      if (secondRater) ratersSeen.add(secondRater);
    }
  }
  return { rows, raters: ratersSeen.size, excludedAfterExposure, excludedBeforeLive, gated: false };
}
