import { ListRow } from "@/components/ui/list-row";
import { StatusChip } from "@/components/ui/status-chip";

export type JobStats = { id: string; title: string; seniority: string; lengthMinutes: number; published: boolean; createdAt: Date; invited: number; completed: number; toReview: number };

/** Jobs as rows: the title, one quiet line of counts, and at most one chip (Draft, or how many wait for review). */
export function JobList({ jobs }: { jobs: JobStats[] }) {
  return (
    <ul className="ui-divide">
      {jobs.map((j) => (
        <ListRow
          key={j.id}
          href={`/dashboard/jobs/${j.id}`}
          ariaLabel={`${j.title}, ${j.published ? "published" : "draft"}, ${j.invited} invited, ${j.completed} completed, ${j.toReview} to review`}
          primary={j.title}
          secondary={`${j.seniority} · ${j.lengthMinutes} min · ${j.invited} invited · ${j.completed} completed`}
          meta={
            !j.published ? (
              <StatusChip status="draft" />
            ) : j.toReview > 0 ? (
              <span className="num text-caption font-medium">{j.toReview} to review</span>
            ) : undefined
          }
        />
      ))}
    </ul>
  );
}
