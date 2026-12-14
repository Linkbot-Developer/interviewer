import { Icon } from "@/components/ui/icon";

export type EvidenceQuoteProps = {
  /** The quoted words, exactly as the AI returned them. */
  text: string;
  /** True when the words were found word for word in the candidate's turn. */
  verified: boolean;
  turnSeq: number | null;
  round: string;
  /** mm:ss into the interview. */
  time: string;
};

/**
 * One quote of evidence. The words are in the serif (they are what a person said) on the highlighter wash,
 * with a text cue about where they came from. An unverified quote has no wash and says so in words.
 */
export function EvidenceQuote({ text, verified, turnSeq, round, time }: EvidenceQuoteProps) {
  const linked = verified && turnSeq !== null;
  return (
    <blockquote className="mt-3 border-0 p-0">
      <p className={linked ? "said text-body" : "said text-body underline decoration-problem decoration-dashed decoration-2 underline-offset-4"}>
        <span className={linked ? "wash" : undefined}>“{text}”</span>
      </p>
      <footer className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-3">
        {linked ? (
          <>
            <a className="text-ink-2 underline underline-offset-2 hover:text-ink" href={`#turn-${turnSeq}`} aria-label={`Found word for word in the transcript: ${round}, ${time}`}>
              Found word for word in the transcript
            </a>
            <span className="num">{round} · {time}</span>
          </>
        ) : (
          <span className="inline-flex items-center gap-2 font-medium text-problem">
            <Icon name="alert" size={14} />
            Not found word for word in the transcript; treat as unverified
          </span>
        )}
      </footer>
    </blockquote>
  );
}

/** The one legend line a scorecard carries: what the serif and the yellow mean (WCAG 1.4.1: yellow alone is never the cue). */
export function EvidenceLegend() {
  return (
    <p className="text-caption text-ink-2">
      <span className="said text-body">Serif text</span> is what the candidate said or typed, as the transcript has it. <span className="wash">Yellow</span> marks words the AI quoted as evidence.
    </p>
  );
}
