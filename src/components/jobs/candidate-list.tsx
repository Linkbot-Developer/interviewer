import { inviteStatus } from "@/lib/invite";
import type { Candidate } from "@/lib/db/schema";
import { toCandidateRow } from "./candidate-rows";
import { CandidateTable } from "./candidate-table";

/** Whether this viewer still owes a decision: finished, not deleted, and undecided or blind to the decision. */
export const needsYou = (c: Candidate, blind: boolean) => !c.deletedAt && inviteStatus(c) === "completed" && (c.decision === null || blind);

/** Needs-you first, longest waiting first; then everyone else, newest first. The input is newest first. */
export function orderPeople(people: Candidate[], blindIds: ReadonlySet<string>): Candidate[] {
  const wait: Candidate[] = [];
  const rest: Candidate[] = [];
  for (const c of people) (needsYou(c, blindIds.has(c.id)) ? wait : rest).push(c);
  wait.sort((a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0));
  return [...wait, ...rest];
}

/** The job's candidates as a sortable table. The first person to review gets the one primary button. */
export function CandidateList({ people, demoIds, blindIds }: { people: Candidate[]; demoIds: ReadonlySet<string>; blindIds: ReadonlySet<string> }) {
  const first = people.find((c) => needsYou(c, blindIds.has(c.id)))?.id;
  const rows = people.map((c) => toCandidateRow(c, { demo: demoIds.has(c.id), blind: blindIds.has(c.id), primary: c.id === first }));
  return <CandidateTable rows={rows} />;
}
