import { SendLinkButton, type NextStage } from "@/components/review/next-link-sheet";
import { STAGE_DECISION_WORD, type PlanStage, type StageRow } from "@/components/review/stage-parts";
import { Disclosure, Sheet } from "@/components/ui/sheet";

type Props = { here: StageRow; earlier: StageRow[]; later: PlanStage[]; name: string; rejected: boolean; nothingYet: boolean; next: NextStage | null; canInvite: boolean };

function laterStageState(st: PlanStage, { here, name, rejected, nothingYet }: Pick<Props, "here" | "name" | "rejected" | "nothingYet">): string {
  if (st.state === "cancelled" || rejected) return "will not happen";
  if (st.n === here.n + 1 && here.decision === "proceed") return "advanced to";
  return nothingYet ? `not unlocked. It opens after Stage ${here.n} is finished and you advance ${name}.` : `not unlocked. It unlocks when you advance ${name}.`;
}

/** The application's other stages: earlier ones with their decision once released, later ones with whether they unlock. */
export function StageList({ here, earlier, later, name, rejected, nothingYet, next, canInvite }: Props) {
  if (earlier.length === 0 && later.length === 0) return null;
  return (
    <Sheet>
      {earlier.length > 0 && (
        <Disclosure summary={<span id="earlier-stages">Earlier stages</span>} meta={String(earlier.length)}>
          <ul className="ui-divide">
            {earlier.map((st) => (
              <li key={st.n} className="py-3">
                <p className="text-callout">Stage {st.n}: {st.title} <span className="text-caption text-ink-3">· {st.kind === "meeting" ? "Meeting" : "AI interview"}</span></p>
                {st.decision !== undefined ? (
                  <p className="text-body text-ink-2">
                    {STAGE_DECISION_WORD[st.decision]}.{" "}
                    <a className="underline underline-offset-2 hover:text-ink" href={`/dashboard/candidates/${st.candidateId}`}>Open Stage {st.n}</a>
                  </p>
                ) : (
                  <p className="text-body text-ink-2">
                    Decision and ratings show after you rate this stage.
                    <span className="text-caption block text-ink-3">This keeps Stage {st.n} from colouring your scores for Stage {here.n}.</span>
                  </p>
                )}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      {later.length > 0 && (
        <ul className="text-body space-y-2 py-3 text-ink-2">
          {later.map((st) => (
            <li key={st.n}>
              Stage {st.n}: {st.title} · {laterStageState(st, { here, name, rejected, nothingYet })}
              {st.n === here.n + 1 && here.decision === "proceed" && st.linkState === "unsent" && st.candidateId && next && (
                <> <SendLinkButton name={name} next={next} canInvite={canInvite} /></>
              )}
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
