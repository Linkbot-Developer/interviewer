"use client";

import { useRef, useState, useTransition } from "react";
import { SaveStatus } from "@/components/ui/save-status";
import { Segmented } from "@/components/ui/segmented";
import { Button } from "@/components/ui/button";
import { EvidenceQuote, type EvidenceQuoteProps } from "./evidence-quote";

/** What a score action hands back: saved, or not saved with the reason in plain words. */
export type ScoreResult = { ok: boolean; error?: string };

export type ScoreRowProps = {
  id: string;
  name: string;
  weight: number;
  roundTitle: string;
  quotes: EvidenceQuoteProps[];
  /** True for a blind second rater: the quotes are left out on purpose, so say that instead of "none found". */
  quotesWithheld?: boolean;
  /** The AI's rationale. Only passed when the job shows AI numbers (Assisted). */
  rationale?: string;
  /** The reviewer's own saved score. */
  yourScore: number | null;
  /** The AI's figure. Ignored unless aiScore allows it. null: too little evidence to score. */
  aiFigure?: number | null;
  aiScore?: "hidden" | "afterRating" | "always";
  /** The score action bound to this candidate and competency (formData key `score`). */
  action: (formData: FormData) => Promise<ScoreResult>;
};

const clock = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * One competency: evidence, then the reviewer's own 1 to 5 score. The score commits 600 ms after the last
 * change or when focus leaves the group, announces once, and can be cleared. The AI's figure is hidden
 * unless the page says otherwise, because showing it beside the control would anchor the human score.
 */
export function ScoreRow({ id, name, weight, roundTitle, quotes, quotesWithheld = false, rationale, yourScore, aiFigure, aiScore = "hidden", action }: ScoreRowProps) {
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
        setStatus({ state: "saved", at: clock() });
      } catch {
        setStatus({ state: "error" });
      }
    });
  };

  const showAi = aiFigure !== undefined && (aiScore === "always" || (aiScore === "afterRating" && saved !== null));

  return (
    <li className="py-6" aria-labelledby={headingId}>
      <h3 id={headingId} className="text-callout">{name}</h3>
      <p className="text-caption text-ink-3">
        {roundTitle} · weight <span className="num">{weight}</span>
      </p>

      {quotesWithheld ? null : quotes.length === 0 ? (
        <p className="text-body mt-3 text-ink-2">No quotes were found for this competency.</p>
      ) : (
        quotes.map((q, i) => <EvidenceQuote key={i} {...q} />)
      )}

      {rationale && (
        <p className="text-body mt-3 text-ink-2">
          <span className="text-caption mr-2 inline-flex items-center rounded-full bg-desk px-2 font-medium text-ink-2">AI draft</span>
          {rationale}
        </p>
      )}

      {/* A real form with the real field name, so the contract with the server action is visible in the markup and works without script. */}
      <form action={async (data) => void (await action(data))} className="mt-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Segmented
            name="score"
            legend={`Your score for ${name}`}
            variant="segments"
            value={saved === null ? null : String(saved)}
            options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: n, ariaLabel: `${n} out of 5` }))}
            onCommit={(v) => v !== last.current && save(v)}
            clearLabel="Clear score"
          />
          <span className="flex items-center gap-3 self-end pb-2">
            <SaveStatus state={status.state} at={status.at} errorText={`${status.message ?? "Could not save. Try again."} The saved score is ${saved === null ? "not set" : saved}.`} onRetry={() => save(last.current)} />
            {saved === null && status.state === "idle" && <span className="text-caption text-ink-3">Not set</span>}
          </span>
        </div>
        <noscript>
          <Button className="mt-2" size="sm" aria-label={`Save score for ${name}`}>Save score</Button>
        </noscript>
      </form>

      {showAi && (
        <p className="text-body mt-3 text-ink-2">
          <span className="text-caption mr-2 inline-flex items-center rounded-full bg-desk px-2 font-medium text-ink-2">AI draft</span>
          {aiFigure === null ? "Not enough evidence to score." : <><span className="num font-medium text-ink">{aiFigure}</span> of 5</>}
        </p>
      )}
    </li>
  );
}
