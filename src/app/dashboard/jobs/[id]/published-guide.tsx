import { unpublishJob } from "@/app/dashboard/guide-actions";
import { Button } from "@/components/ui/button";
import { Disclosure, Section } from "@/components/ui/sheet";
import type { Job } from "@/lib/db/schema";
import { ROUND_LABELS, UNSCORED_ROUNDS, questionPlan, type Round } from "@/lib/guide/schema";

/** How the interview treats one question, for the read-only guide: core or optional, must-ask, its time. */
function questionTag(round: Round, index: number): string {
  const q = questionPlan(round)[index]!;
  const parts = [q.core ? "Core" : "Optional"];
  if (q.mustAsk) parts.push("must-ask");
  parts.push(`${q.budgetSeconds} s`);
  return parts.join(" · ");
}

export function PublishedGuide({ job, revertable }: { job: Job; revertable: boolean }) {
  return (
    <Section>
      <Disclosure
        summary={
          <span id="guide-h" className="text-callout">
            Interview guide
          </span>
        }
        meta={`${job.guide.rounds.length} rounds · ${job.lengthMinutes} min`}
      >
        <p className="text-caption max-w-prose text-ink-2">
          Locked while candidates are interviewed against it, so everyone is assessed on the same rubric. To correct it, use “Duplicate job” under Job settings and invite new candidates to the copy.
        </p>
        {revertable && (
          <form action={unpublishJob.bind(null, job.id)} className="mt-3">
            <Button size="sm">Revert to draft to edit</Button>
          </form>
        )}
        <ol className="mt-3 ui-divide">
          {job.guide.rounds.map((round, i) => (
            <li key={round.id}>
              <Disclosure
                summary={
                  <span className="flex items-baseline gap-3">
                    <span className="num text-ink-3">{i + 1}</span>
                    <span className="min-w-0 break-words">{round.title}</span>
                  </span>
                }
                meta={
                  <span className="hidden sm:inline">
                    {ROUND_LABELS[round.type]} · {round.minutes} min
                  </span>
                }
              >
                <p className="text-caption text-ink-2">{round.goal}</p>
                <ul className="mt-2 list-disc space-y-2 pl-6">
                  {round.questions.map((q, k) => (
                    <li key={q + k}>
                      {q}
                      {!UNSCORED_ROUNDS.includes(round.type) && <span className="text-caption ml-2 text-ink-3">{questionTag(round, k)}</span>}
                    </li>
                  ))}
                </ul>
                {round.competencies.map((c) => (
                  <div key={c.id} className="mt-3 border-t border-rule pt-3">
                    <p className="font-semibold">
                      {c.name} <span className="font-normal text-ink-3">· weight {c.weight}</span>
                    </p>
                    <p className="text-ink-2">{c.description}</p>
                    <p className="text-caption mt-1 text-ink-2">
                      <strong>1:</strong> {c.rubric.low} <strong>3:</strong> {c.rubric.mid} <strong>5:</strong> {c.rubric.high}
                    </p>
                  </div>
                ))}
              </Disclosure>
            </li>
          ))}
        </ol>
      </Disclosure>
    </Section>
  );
}
