import type { Db } from "@/lib/db";
import type { Candidate } from "@/lib/db/schema";
import { loadRatings } from "@/lib/review/ledger";
import { ratingBy, sameRater, type Viewer } from "@/lib/review/visibility";

/**
 * Candidates whose decision this viewer must not see: a blind second rating is requested and this person did
 * not rate first. The same rule as getReviewView's `canSecondRate` / `quotesWithheld`, without reading the
 * scorecard, so it records nothing as shown. Only candidates that have a decision and a pending second rating
 * cost a query.
 */
export async function blindDecisionIds(db: Db, people: Pick<Candidate, "id" | "decision" | "secondRating">[], viewer: Viewer): Promise<Set<string>> {
  const asked = people.filter((p) => p.decision !== null && p.secondRating === "requested");
  const flags = await Promise.all(
    asked.map(async (p) => {
      const firsts = (await loadRatings(db, p.id)).filter((r) => r.role === "first");
      return firsts.some((r) => sameRater(ratingBy(r), viewer)) ? null : p.id;
    }),
  );
  return new Set(flags.filter((id): id is string => id !== null));
}
