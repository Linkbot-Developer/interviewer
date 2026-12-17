import { Icon } from "@/components/ui/icon";
import { Note } from "@/components/ui/note";
import { Section, Sheet } from "@/components/ui/sheet";
import { formatDate } from "@/lib/format";
import { BAND_LABELS } from "@/lib/report/schema";
import type { ReviewView } from "@/lib/review/view";
import type { AiOverall } from "@/lib/review/visibility";
import { AiAssessmentButton } from "./ai-assessment-button";
import { AiTag, ScoreSquares } from "./ai-parts";
import { EvidenceLegend } from "./evidence-quote";
import { ScoreRow, type ScoreRowProps } from "./score-row";

/**
 * Where the stored AI assessment stands. none: never asked for, so nothing was spent. pending: a run is writing it.
 * failed: the last run failed, with the reason in words; an earlier assessment, if any, is kept.
 */
export type ReportState = { state: "none" } | { state: "pending" } | { state: "ready" } | { state: "failed"; reason: string };

export type AssessmentPanelProps = {
  candidateId: string;
  view: Pick<ReviewView, "aiVisible" | "hasReport" | "heuristic" | "overall" | "unrated" | "quotesWithheld" | "preparedAt">;
  /** A blind second rating is open for this viewer: no AI assessment, no quotes. */
  blind: boolean;
  /** The reviewer opened the AI assessment (the page's ?ai=1). It shows only when they may see it and one is stored. */
  open: boolean;
  report: ReportState;
  /** One per competency, in guide order. `ai` and quotes are set on a row only while the AI assessment is open. */
  rows: ScoreRowProps[];
};

/**
 * The assessment of one interview: the reviewer's own score for each competency, and the AI's assessment, closed until the
 * reviewer opens it. Opening it is what asks the AI to write it, once; after that everyone opens the stored one. Open, it puts
 * the AI's fit, summary, strengths and concerns on top, and its score, rationale and quotes in each competency beside the
 * reviewer's. In Rate first it cannot be opened until the reviewer has scored every competency. It supports a human decision
 * and never makes one.
 */
export function AssessmentPanel({ candidateId, view, blind, open, report, rows }: AssessmentPanelProps) {
  const total = rows.length;
  const scored = rows.filter((r) => !view.unrated.includes(r.id)).length;
  const shown = !blind && open && view.aiVisible && view.overall !== undefined;
  return (
    <Sheet labelledBy="assessment">
      <h2 id="assessment" className="text-title3 scroll-mt-4">{blind ? "Assessment, second rating" : "Assessment"}</h2>

      {blind ? (
        <p className="text-body mt-2 text-ink-2">Score each competency from the transcript. The AI&apos;s assessment stays hidden until you finish.</p>
      ) : !view.aiVisible ? (
        <Locked scored={scored} total={total} />
      ) : shown ? (
        <Overall candidateId={candidateId} overall={view.overall!} preparedAt={view.preparedAt} heuristic={view.heuristic} failed={report.state === "failed" ? report.reason : null} />
      ) : (
        <Closed candidateId={candidateId} report={report} hasReport={view.hasReport} preparedAt={view.preparedAt} />
      )}

      <Section
        title="Competencies"
        titleId="competencies"
        level={3}
        action={
          <span className="text-caption num text-ink-3" role="status">
            You scored {scored} of {total}
          </span>
        }
      >
        {shown && !view.quotesWithheld && <EvidenceLegend />}
        <ul className="ui-divide">
          {rows.map((r) => (
            <ScoreRow key={r.id} {...r} />
          ))}
        </ul>
      </Section>
    </Sheet>
  );
}

const WHAT_IT_HOLDS = "Its reading of the fit for the role, a summary, strengths and concerns, and a score with quotes for each competency.";

/** The AI assessment, closed. Nothing the AI wrote is on the page; the button opens a stored one, or asks for one. */
function Closed({ candidateId, report, hasReport, preparedAt }: { candidateId: string; report: ReportState; hasReport: boolean; preparedAt: Date | null }) {
  const failed = report.state === "failed" && !hasReport ? report.reason : null;
  const status = hasReport
    ? preparedAt && <>Prepared <span className="num">{formatDate(preparedAt)}</span>.</>
    : report.state === "pending"
      ? "Being prepared now. It opens here when it is ready."
      : failed
        ? null
        : "Not generated yet. The AI writes it when you ask, which takes up to a minute.";
  return (
    <section className="ui-section" aria-labelledby="ai-closed">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <AiTag />
            <h3 id="ai-closed" className="text-callout">AI assessment</h3>
          </div>
          <p className="text-body ui-measure-prose mt-1 text-ink-2">{WHAT_IT_HOLDS}</p>
          {status && (
            <p className="text-caption mt-1 flex items-center gap-1.5 text-ink-3" role="status">
              {report.state === "pending" && !hasReport && <Icon name="clock" size={14} className="text-info" />}
              <span>{status}</span>
            </p>
          )}
        </div>
        <AiAssessmentButton candidateId={candidateId} action={hasReport ? "open" : "generate"} label={failed ? "Try again" : "Show AI assessment"} />
      </div>
      {failed && (
        <div className="mt-4">
          <Note tier="problem" title="The AI assessment could not be generated.">
            {failed} The transcript is complete and can be reviewed without it.
          </Note>
        </div>
      )}
    </section>
  );
}

/** The AI's overall view. Its fit is the band: arithmetic over the competency scores and the guide's weights. */
function Overall({ candidateId, overall, preparedAt, heuristic, failed }: { candidateId: string; overall: AiOverall; preparedAt: Date | null; heuristic: boolean; failed: string | null }) {
  const { label, hint } = BAND_LABELS[overall.band];
  const partial = overall.coverage < 1;
  return (
    <section className="ui-section @container" aria-labelledby="ai-fit">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <p className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-x-2 gap-y-1">
          <AiTag />
          <span className="text-caption text-ink-3">
            The AI&apos;s reading of the evidence against this role&apos;s rubric{preparedAt && <>, <span className="num">{formatDate(preparedAt)}</span></>}
          </span>
        </p>
        <div className="flex flex-wrap items-start gap-2">
          <AiAssessmentButton candidateId={candidateId} action="regenerate" label={failed ? "Try again" : "Regenerate"} variant="quiet" />
          <AiAssessmentButton candidateId={candidateId} action="hide" label="Hide AI assessment" variant="quiet" />
        </div>
      </div>

      {failed && (
        <div className="mt-4">
          <Note tier="problem" title="A new AI assessment could not be generated.">
            {failed} Below is the last assessment that was generated.
          </Note>
        </div>
      )}
      {heuristic && (
        <div className="mt-4">
          <Note tier="attention" title="Demo scoring.">
            No AI model produced this assessment; the numbers come from a simple heuristic over answer length and detail. Do not rely on them.
          </Note>
        </div>
      )}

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

/** Rate first, before every competency has the reviewer's score: the AI's assessment cannot be opened, so it cannot shape theirs. */
function Locked({ scored, total }: { scored: number; total: number }) {
  return (
    <section className="ui-section" aria-labelledby="ai-closed">
      <p>
        <AiTag />
      </p>
      <h3 id="ai-closed" className="text-callout mt-3">The AI&apos;s assessment opens when you have scored every competency</h3>
      <p className="text-body ui-measure-prose mt-1 text-ink-2">Then you can open its fit for the role, its summary, strengths and concerns, and its score for each competency beside yours. Scoring first keeps your scores your own.</p>
      <p className="mt-3 flex items-center gap-3">
        <ScoreSquares value={scored} of={total} />
        <span className="text-caption num text-ink-3">
          {scored} of {total} scored
        </span>
      </p>
    </section>
  );
}
