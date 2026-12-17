"use client";

import { useRef, useState, useTransition } from "react";
import { SaveStatus } from "@/components/ui/save-status";
import { Segmented } from "@/components/ui/segmented";
import { Button } from "@/components/ui/button";
import { nowClock } from "@/lib/format";
import { AiTag, ScoreSquares } from "./ai-parts";
import { EvidenceQuote, type EvidenceQuoteProps } from "./evidence-quote";

type ScoreResult = { ok: boolean; error?: string };

export type ScoreRowProps = {
  id: string;
  name: string;
  weight: number;
  roundTitle: string;
  quotes: EvidenceQuoteProps[];
  /** True when the quotes are left out on purpose, so no "none found" line shows. */
  quotesWithheld?: boolean;
  /** A null score means too little evidence. */
  ai?: { score: number | null; rationale: string };
  yourScore: number | null;
  /** Saves the score in the formData key `score`. */
  action: (formData: FormData) => Promise<ScoreResult>;
};

const SCORE_OPTIONS = [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: n, ariaLabel: `${n} out of 5` }));

/** One competency of the assessment: the AI's score and rationale when shown, the evidence quotes, and the reviewer's own 1 to 5 score that saves on commit. */
export function ScoreRow({ id, name, weight, roundTitle, quotes, quotesWithheld = false, ai, yourScore, action }: ScoreRowProps) {
  const [saved, setSaved] = useState<number | null>(yourScore);
  const [status, setStatus] = useState<{ state: "idle" | "saving" | "saved" | "error"; at?: string; message?: string }>({ state: "idle" });
  const [, startTransition] = useTransition();
  const last = useRef<string | null>(yourScore === null ? null : String(yourScore));
  const headingId = `competency-${id}`;

  const save = (v: string | null) => {
    last.current = v;
    setStatus({ state: "saving" });
    startTransition(async () => {
      const data = new FormData();
      data.set("score", v ?? "");
      try {
        const result = await action(data);
        if (!result.ok) return setStatus({ state: "error", message: result.error });
        setSaved(v === null ? null : Number(v));
        setStatus({ state: "saved", at: nowClock() });
      } catch {
        setStatus({ state: "error" });
      }
    });
  };

  const evidence = ai !== undefined || !quotesWithheld;

  return (
    <li className="py-6" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 id={headingId} className="text-callout">{name}</h4>
        <p className="text-caption text-ink-3">
          {roundTitle} · weight <span className="num">{weight}</span>
        </p>
      </div>

      <div className={evidence ? "mt-3 grid gap-x-8 gap-y-4 @xl:grid-cols-[minmax(0,1fr)_15rem]" : "mt-3"}>
        {evidence && (
          <div className="min-w-0">
            {ai && (
              <div className="mb-3">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <AiTag />
                  {ai.score === null ? (
                    <span className="text-body text-ink-2">Not enough evidence to score</span>
                  ) : (
                    <>
                      <ScoreSquares value={ai.score} />
                      <span className="text-body">
                        <span className="num font-medium">{ai.score}</span> of 5
                      </span>
                    </>
                  )}
                </p>
                <p className="text-body mt-1 text-ink-2">{ai.rationale}</p>
              </div>
            )}
            {quotesWithheld ? null : quotes.length === 0 ? (
              <p className="text-body text-ink-2">No quotes were found for this competency.</p>
            ) : (
              quotes.map((q, i) => <EvidenceQuote key={i} {...q} />)
            )}
          </div>
        )}

        <form action={async (data) => void (await action(data))} className="min-w-0">
          <Segmented
            name="score"
            legend={
              <>
                Your score<span className="sr-only"> for {name}</span>
              </>
            }
            variant="segments"
            value={saved === null ? null : String(saved)}
            options={SCORE_OPTIONS}
            onCommit={(v) => v !== last.current && save(v)}
            clearLabel="Clear score"
          />
          <div className="mt-2 flex min-h-6 items-center gap-3">
            <SaveStatus state={status.state} at={status.at} errorText={`${status.message ?? "Could not save. Try again."} The saved score is ${saved === null ? "not set" : saved}.`} onRetry={() => save(last.current)} />
            {saved === null && status.state === "idle" && <span className="text-caption text-ink-3">Not set</span>}
          </div>
          <noscript>
            <Button className="mt-2" size="sm" aria-label={`Save score for ${name}`}>Save score</Button>
          </noscript>
        </form>
      </div>
    </li>
  );
}
