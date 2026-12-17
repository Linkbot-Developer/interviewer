"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { setDecision } from "@/app/dashboard/actions";
import { Button } from "@/components/ui/button";
import { FieldError, Help } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { nowClock } from "@/lib/format";

type Decision = "shortlist" | "hold" | "reject" | "proceed";
type Choice = Exclude<Decision, "proceed">;

const WORD: Record<Decision, string> = { shortlist: "Shortlisted", hold: "On hold", reject: "Rejected", proceed: "Advanced" };
const UNDO_MS = 10_000;

/** Shortlist, Hold and Reject toggles that announce the saved decision with the time, offer Undo for 10 seconds, and Clear. */
export function DecisionControls({
  candidateId,
  decision,
  setBy,
  setOn,
  me,
  canDecide,
}: {
  candidateId: string;
  decision: Decision | null;
  setBy: string | null;
  /** When the saved decision was set, formatted on the server. */
  setOn: string;
  /** The signed-in person's email. */
  me: string;
  canDecide: boolean;
}) {
  const [current, setCurrent] = useState<Decision | null>(decision);
  const [said, setSaid] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ prev: Decision | null } | null>(null);
  const [error, setError] = useState(false);
  const [pending, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const awaiting = useRef<{ next: Choice | null; prev: Decision | null; announce: (at: string) => string; allowUndo: boolean } | null>(null);

  useEffect(() => {
    if (pending) return;
    setCurrent(decision);
    const a = awaiting.current;
    if (!a) return;
    if (decision === a.next) {
      awaiting.current = null;
      setSaid(a.announce(nowClock()));
      if (a.allowUndo) {
        setUndo({ prev: a.prev });
        timer.current = setTimeout(() => setUndo(null), UNDO_MS);
      } else setUndo(null);
      return;
    }
    const t = setTimeout(() => {
      if (awaiting.current !== a) return;
      awaiting.current = null;
      setCurrent(a.prev);
      setUndo(null);
      setError(true);
    }, 1500);
    return () => clearTimeout(t);
  }, [decision, pending]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const apply = (next: Choice | null, prev: Decision | null, announce: (at: string) => string, allowUndo: boolean) => {
    clearTimeout(timer.current);
    setError(false);
    setCurrent(next);
    awaiting.current = null;
    startTransition(async () => {
      try {
        await setDecision(candidateId, next);
        awaiting.current = { next, prev, announce, allowUndo };
      } catch {
        setCurrent(prev);
        setError(true);
      }
    });
  };

  const choose = (d: Choice) => {
    if (current === d) return;
    apply(d, current, (at) => `${WORD[d]}. Set by you at ${at}.`, true);
  };

  const undoTo: Choice | null | undefined = undo && undo.prev !== "proceed" ? undo.prev : undefined;
  const idle = current === null ? "No decision yet" : said ?? `${WORD[current]}. Set by ${setBy === me ? "you" : setBy ?? "someone"} on ${setOn}.`;
  const reason = canDecide ? null : "You can decide once the interview has finished.";

  return (
    <div id="decision" tabIndex={-1} className="ui-actionbar scroll-mt-4 border-t border-edge bg-sheet! backdrop-blur-none! outline-none" role="region" aria-label="Decision">
      <div className="ui-actionbar-inner flex-col items-stretch! gap-2! py-2! sm:flex-row sm:items-center!">
        <div className="min-w-0">
          <p role="status" className="text-caption truncate font-medium sm:text-body sm:whitespace-normal">
            {idle}
          </p>
          {reason && <Help id="decide-why">{reason}</Help>}
          {error && <FieldError live>Could not save the decision. Check your connection and try again.</FieldError>}
        </div>
        <div className="flex items-center gap-3">
          <div role="group" aria-label="Choose a decision" className="grid flex-1 grid-cols-3 gap-2 sm:flex sm:flex-none">
            {(["shortlist", "hold", "reject"] as const).map((d) => (
              <Button
                key={d}
                type="button"
                aria-pressed={current === d}
                disabled={!canDecide}
                describedBy={reason ? "decide-why" : undefined}
                onClick={() => choose(d)}
                className="min-w-0 sm:min-w-24 aria-pressed:border-ink aria-pressed:bg-ink aria-pressed:text-white aria-pressed:hover:bg-ink"
              >
                {current === d && <Icon name="check" size={16} />}
                {d === "shortlist" ? "Shortlist" : d === "hold" ? "Hold" : "Reject"}
              </Button>
            ))}
          </div>
          {undoTo !== undefined && (
            <Button type="button" variant="quiet" onClick={() => apply(undoTo, current, (at) => (undoTo ? `${WORD[undoTo]}. Set by you at ${at}.` : `Decision cleared at ${at}.`), false)}>
              Undo
            </Button>
          )}
          {current && undoTo === undefined && (
            <Button type="button" variant="quiet" onClick={() => apply(null, current, (at) => `Decision cleared at ${at}.`, true)}>
              Clear decision
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
