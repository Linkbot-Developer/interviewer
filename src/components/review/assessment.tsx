import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { Section, Sheet } from "@/components/ui/sheet";
import { formatDate } from "@/lib/format";
import { BAND_LABELS } from "@/lib/report/schema";
import type { ReviewView } from "@/lib/review/view";
import type { AiOverall } from "@/lib/review/visibility";
import { AiTag, ScoreSquares } from "./ai-parts";
import { EvidenceLegend } from "./evidence-quote";
import { RegenerateAssessment } from "./regenerate-assessment";
import { ScoreRow, type ScoreRowProps } from "./score-row";

/** Where the stored report stands. `failed` keeps the last good report, if any, and says why in words. */
export type ReportState = { state: "pending" } | { state: "ready" } | { state: "failed"; reason: string };

export type AssessmentPanelProps = {
  candidateId: string;
  view: Pick<ReviewView, "aiVisible" | "hasReport" | "heuristic" | "overall" | "unrated" | "quotesWithheld" | "preparedAt">;
  /** A blind second rating is open for this viewer: no AI assessment, no quotes, no regenerate. */
  blind: boolean;
  report: ReportState;
  /** One per competency, in guide order. `ai` is set on a row only when `view.aiVisible`. */
  rows: ScoreRowProps[];
};

/**
 * The assessment of one interview: the AI's overall view (fit, summary, strengths, concerns) on top, then each competency
 * once, with the AI's score, rationale and quotes beside the reviewer's own score. In Rate first the AI part stays closed
 * until the reviewer has scored every competency. It supports a human decision and never makes one.
 */
export function AssessmentPanel({ candidateId, view, blind, report, rows }: AssessmentPanelProps) {
  const total = rows.length;
  const scored = rows.filter((r) => !view.unrated.includes(r.id)).length;
  return (
    <Sheet labelledBy="assessment">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="assessment" className="text-title3 scroll-mt-4">{blind ? "Assessment, second rating" : "Assessment"}</h2>
        {!blind && <RegenerateAssessment candidateId={candidateId} label={report.state === "failed" ? "Try again" : view.hasReport ? "Regenerate" : "Generate assessment"} />}
      </div>

      {report.state === "failed" && (
        <div className="mt-4">
          <Note tier="problem" title="The AI assessment could not be generated.">
            {report.reason} {view.hasReport ? "Below is the last assessment that was generated." : "The transcript is complete and can be reviewed without it."}
          </Note>
        </div>
      )}
      {view.hasReport && view.heuristic && (
        <div className="mt-4">
          <Note tier="attention" title="Demo scoring.">
            No AI model produced this assessment; the numbers come from a simple heuristic over answer length and detail. Do not rely on them.
          </Note>
        </div>
      )}

      {!view.hasReport && report.state !== "failed" && (
        <p className="text-body mt-4 flex items-start gap-2 text-ink-2" role="status">
          <Icon name="clock" size={20} className="mt-0.5 shrink-0 text-info" />
          The AI assessment is being prepared. This takes a few minutes. Reload the page to check.
        </p>
      )}

      {view.hasReport && (
        <>
          {blind ? (
            <p className="text-body mt-2 text-ink-2">Score each competency from the transcript. The AI&apos;s assessment stays hidden until you finish.</p>
          ) : view.overall ? (
            <Overall overall={view.overall} preparedAt={view.preparedAt} />
          ) : (
            <Closed scored={scored} total={total} />
          )}

          <Section
            title="Competencies"
            titleId="competencies"
            level={3}
            action={
              <span className="text-caption num text-ink-3" role="status">
                You scored {scored} of {total}
                {scored === total && view.aiVisible && <span className="sr-only">. The AI&apos;s assessment is shown above.</span>}
              </span>
            }
          >
            {!view.quotesWithheld && <EvidenceLegend />}
            <ul className="ui-divide">
              {rows.map((r) => (
                <ScoreRow key={r.id} {...r} />
              ))}
            </ul>
          </Section>
        </>
      )}
    </Sheet>
  );
}

/** The AI's overall view. Its fit is the band: arithmetic over the competency scores and the guide's weights. */
function Overall({ overall, preparedAt }: { overall: AiOverall; preparedAt: Date | null }) {
  const { label, hint } = BAND_LABELS[overall.band];
  const partial = overall.coverage < 1;
  return (
    <section className="ui-section @container" aria-labelledby="ai-fit">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <AiTag />
        <span className="text-caption text-ink-3">
          The AI&apos;s reading of the evidence against this role&apos;s rubric{preparedAt && <>, <span className="num">{formatDate(preparedAt)}</span></>}
        </span>
      </p>
      <h3 id="ai-fit" className="text-title3 mt-3">
        <span className="sr-only">AI assessment: </span>
        {label}
      </h3>
      <p className="text-body text-ink-2">{hint}</p>
      {overall.weightedScore !== null && (
        <p className="text-caption num mt-1 text-ink-3">
          Weighted score {overall.weightedScore.toFixed(2)} of 5{partial && `, from competencies worth ${Math.round(overall.coverage * 100)}% of the rubric weight`}
        </p>
      )}
      {partial && <p className="text-caption mt-1 text-ink-3">Competencies without enough evidence have no AI score below.</p>}

      <p className="text-body ui-measure-prose mt-4">{overall.summary}</p>

      <div className="mt-4 grid gap-x-8 gap-y-4 @lg:grid-cols-2">
        <Points title="Strengths" items={overall.strengths} />
        <Points title="Concerns" items={overall.gaps} />
      </div>

      <p className="text-caption mt-4 text-ink-3">The fit comes from the competency scores below and the guide&apos;s weights. Delivery metrics and integrity signals are not part of it. You make the decision.</p>
    </section>
  );
}

function Points({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="min-w-0">
      <h4 className="text-callout">{title}</h4>
      {items.length > 0 ? (
        <ul className="text-body mt-1 list-disc space-y-1 pl-5">
          {items.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      ) : (
        <p className="text-body mt-1 text-ink-3">None noted.</p>
      )}
    </div>
  );
}

/** Rate first, before every competency has the reviewer's score: the AI's view stays closed so it cannot shape theirs. */
function Closed({ scored, total }: { scored: number; total: number }) {
  return (
    <section className="ui-section" aria-labelledby="ai-closed">
      <p>
        <AiTag />
      </p>
      <h3 id="ai-closed" className="text-callout mt-3">The AI&apos;s assessment opens when you have scored every competency</h3>
      <p className="text-body ui-measure-prose mt-1 text-ink-2">Then its fit for the role, its summary, strengths and concerns, and its score for each competency appear here and beside yours. Scoring first keeps your scores your own.</p>
      <p className="mt-3 flex items-center gap-3">
        <ScoreSquares value={scored} of={total} />
        <span className="text-caption num text-ink-3">
          {scored} of {total} scored
        </span>
      </p>
    </section>
  );
}
