import { inviteStatus } from "@/lib/invite";
import type { Candidate } from "@/lib/db/schema";
import { toCandidateRow } from "./candidate-rows";
import { CandidateTable } from "./candidate-table";

/** Waiting for a decision from this viewer: finished, not deleted, and (for a blind rater) always. */
export const needsYou = (c: Candidate, blind: boolean) => !c.deletedAt && inviteStatus(c) === "completed" && (c.decision === null || blind);

/** Needs-you first, longest waiting first; then everyone else, newest first. The input is newest first. */
export function orderPeople(people: Candidate[], blindIds: ReadonlySet<string>): Candidate[] {
  const wait = people.filter((c) => needsYou(c, blindIds.has(c.id))).sort((a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0));
  const rest = people.filter((c) => !needsYou(c, blindIds.has(c.id)));
  return [...wait, ...rest];
}

/**
 * The job's candidates as a sortable table, in the order given until a header is chosen. ONE primary button in it: the first person
 * to review. No AI band or score is shown here; a reviewer reads those on the candidate page, under the job's review mode.
 */
export function CandidateList({ people, demoIds, blindIds }: { people: Candidate[]; demoIds: ReadonlySet<string>; blindIds: ReadonlySet<string> }) {
  const first = people.find((c) => needsYou(c, blindIds.has(c.id)))?.id;
  const rows = people.map((c) => toCandidateRow(c, { demo: demoIds.has(c.id), blind: blindIds.has(c.id), primary: c.id === first }));
  return <CandidateTable rows={rows} />;
}
