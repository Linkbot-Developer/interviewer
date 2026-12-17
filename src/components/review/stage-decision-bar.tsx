"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { advanceStage, holdStage, rejectStage, shortlistStage } from "@/app/dashboard/stages/actions";
import { Button } from "@/components/ui/button";
import { FieldError, Help } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { nowClock } from "@/lib/format";
import type { StageDecision } from "@/lib/stages/types";
import { NextLinkSheet, type NextStage } from "./next-link-sheet";
import { CHOICE_DECISION, CHOICE_LABEL, DECISION_CHOICE, STAGE_DECISION_WORD, rejectConsequence, stageChoices, undecidedLine, type StageChoice } from "./stage-parts";

const STAGE_ACTIONS: Record<StageChoice, typeof advanceStage> = { advance: advanceStage, shortlist: shortlistStage, hold: holdStage, reject: rejectStage };

const SAVE_ERROR = "Could not save the decision. Check your connection and try again.";

/**
 * The decision bar of a multi-stage application: Advance (Shortlist on the last stage), Hold and Reject. Reject, and
 * Advance on an interrupted stage, ask for confirmation first. After Advance it opens the sheet that sends the next link.
 */
export function StageDecisionBar({
  candidateId,
  name,
  isFinal,
  decision,
  canDecide,
  laterStages,
  next,
  canInvite,
  interrupted,
}: {
  candidateId: string;
  name: string;
  isFinal: boolean;
  decision: StageDecision | undefined;
  canDecide: boolean;
  /** Stages after this one that a reject cancels. */
  laterStages: number;
  next: NextStage | null;
  canInvite: boolean;
  /** What happened, in words, when the stage ended on a technical event. */
  interrupted: string | null;
}) {
  const [current, setCurrent] = useState<StageDecision | undefined>(decision);
  const [said, setSaid] = useState<string | null>(null);
  const [asking, setAsking] = useState<StageChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [madeId, setMadeId] = useState<string | null>(null);
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const askRef = useRef<HTMLDivElement>(null);

  const run = (choice: StageChoice, opts: { confirmed?: boolean; acknowledged?: boolean } = {}) => {
    setError(null);
    startTransition(async () => {
      try {
        const r = await STAGE_ACTIONS[choice](candidateId, opts);
        if (!r.ok) return setError(r.error ?? SAVE_ERROR);
        setCurrent(CHOICE_DECISION[choice]);
        setAsking(null);
        setSaid(`${STAGE_DECISION_WORD[CHOICE_DECISION[choice]]}. Set by you at ${nowClock()}.${choice === "advance" && next ? ` Next: send the Stage ${next.n} link.` : ""}`);
        if (choice === "advance" && next) {
          const made = r.nextCandidateId ?? null;
          if (made) setMadeId(made);
          if (made || next.candidateId) setSheet(true);
          else router.refresh();
        }
      } catch {
        setError(SAVE_ERROR);
      }
    });
  };

  const choose = (choice: StageChoice) => {
    if (current === CHOICE_DECISION[choice] || current === "reject") return;
    if (choice === "reject" || (interrupted && (choice === "advance" || choice === "shortlist"))) {
      setAsking(choice);
      setTimeout(() => askRef.current?.focus(), 0);
      return;
    }
    run(choice);
  };

  const closed = current === "reject";
  const pressed = current && DECISION_CHOICE[current];
  const nextId = next?.candidateId || madeId || "";
  const idle = current ? said ?? `${STAGE_DECISION_WORD[current]}.${closed ? " The application is closed." : ""}` : undecidedLine(isFinal, next?.n ?? null);
  const reason = closed ? "This application is closed. A rejected application cannot be reopened." : canDecide ? null : "You can decide once the interview has finished.";

  return (
    <div id="decision" tabIndex={-1} className="ui-actionbar scroll-mt-4 border-t border-edge bg-sheet! backdrop-blur-none! outline-none" role="region" aria-label="Decision">
      <div className="ui-actionbar-inner flex-col items-stretch! gap-2! py-2! sm:flex-row sm:items-center!">
        <div className="min-w-0">
          <p role="status" className="text-caption truncate font-medium sm:text-body sm:whitespace-normal">{idle}</p>
          {reason && <Help id="decide-why">{reason}</Help>}
          {error && <FieldError live>{error}</FieldError>}
        </div>
        <div className="flex items-center gap-3">
          <div role="group" aria-label="Choose a decision" className="grid flex-1 grid-cols-3 gap-2 sm:flex sm:flex-none">
            {stageChoices(isFinal).map((c) => (
              <Button
                key={c}
                type="button"
                aria-pressed={pressed === c}
                disabled={!canDecide || (closed && c !== "reject")}
                describedBy={reason ? "decide-why" : undefined}
                onClick={() => choose(c)}
                className={`min-w-0 sm:min-w-24 aria-pressed:border-ink aria-pressed:bg-ink aria-pressed:text-white aria-pressed:hover:bg-ink ${c === "reject" ? "sm:ml-3" : ""}`}
              >
                {pressed === c && <Icon name="check" size={16} />}
                {CHOICE_LABEL[c]}
              </Button>
            ))}
          </div>
          {current === "proceed" && next && (
            <Button type="button" variant="quiet" onClick={() => (nextId ? setSheet(true) : router.refresh())}>Send the Stage {next.n} link</Button>
          )}
        </div>
        {asking && (
          <div ref={askRef} tabIndex={-1} role="group" aria-label={asking === "reject" ? `Reject ${name}?` : "Decide an interrupted stage?"} className="basis-full space-y-3 rounded-card bg-desk p-4 outline-none">
            <p className="text-callout">{asking === "reject" ? `Reject ${name}?` : `${CHOICE_LABEL[asking]} ${name}?`}</p>
            {interrupted && <p className="text-body text-ink-2">{interrupted} Decide anyway only if you have taken that into account.</p>}
            {asking === "reject" && <p className="text-body text-ink-2">{rejectConsequence(name, laterStages)}</p>}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant={asking === "reject" ? "danger" : "primary"}
                loading={pending}
                onClick={() => run(asking, { confirmed: asking === "reject" ? true : undefined, acknowledged: interrupted ? true : undefined })}
              >
                {asking === "reject" ? `Reject ${name}` : CHOICE_LABEL[asking]}
              </Button>
              <Button type="button" variant="quiet" onClick={() => setAsking(null)}>Cancel</Button>
            </div>
          </div>
        )}
      </div>
      {next && <NextLinkSheet open={sheet} onClose={() => setSheet(false)} name={name} next={{ ...next, candidateId: nextId }} canInvite={canInvite} />}
    </div>
  );
}
