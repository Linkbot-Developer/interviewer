"use client";

import type { ReactNode } from "react";
import { useStageTimes, useStageWhen } from "./stage-view";
import { TerminalPage } from "./terminal-page";
import type { CandidateConfig, Stage } from "./types";
import * as W from "./wording";

type StageStateView = Extract<Stage, { kind: "stage_state" }>["view"];

/** The page of a stage link that cannot run yet or any more, with "Your data" holding the `withdraw` erase control. */
export function StageStatePage({ config, view, withdraw }: { config: CandidateConfig; view: StageStateView; withdraw: ReactNode }) {
  const stage = config.stage;
  const times = useStageTimes(config);
  const yourData = (
    <section aria-labelledby="your-data">
      <h2 id="your-data" className="text-title3 text-ink">
        Your data
      </h2>
      <div className="mt-4">{withdraw}</div>
    </section>
  );

  if (view === "cancelled") {
    return (
      <TerminalPage config={config} title={W.STAGE_CANCELLED.title} icon="info" action={yourData}>
        <p>{W.STAGE_CANCELLED.text}</p>
      </TerminalPage>
    );
  }
  if (view === "confirming") {
    return (
      <TerminalPage config={config} title={W.STAGE_CONFIRMING_TITLE} icon="clock" action={yourData}>
        <p>{W.stageConfirmingText(W.wordingCtx(config))}</p>
      </TerminalPage>
    );
  }
  if (view === "closed") {
    return (
      <TerminalPage config={config} title={W.STAGE_CLOSED_TITLE} icon="clock" action={yourData}>
        <p>
          {times ? `It was on ${times.inSentence}. ` : ""}
          {W.STAGE_CLOSED_TAIL}
        </p>
      </TerminalPage>
    );
  }
  return (
    <TerminalPage config={config} title={W.STAGE_NOT_OPEN_TITLE} icon="clock" action={yourData}>
      {stage && (
        <p className="text-callout text-ink">
          Stage {stage.stageN} of {stage.stageM}: {stage.title}
        </p>
      )}
      <p>
        {times ? `It opens on ${times.inSentence}.${times.joinFrom ? ` You can join from ${times.joinFrom}.` : ""} ` : ""}
        {W.STAGE_NOT_OPEN_TAIL}
      </p>
    </TerminalPage>
  );
}

/** The "What happens next" body of the closing page: the next stage's time when it is planned, otherwise the single-stage text. */
export function StageNextSteps({ config }: { config: CandidateConfig }) {
  const stage = config.stage;
  const ctx = W.wordingCtx(config);
  const when = useStageWhen(config, stage?.nextStageStart);
  if (stage?.nextStepKind === "next_planned" && when) {
    return (
      <>
        {W.nextStepsScheduled(ctx, stage.stageN + 1, stage.stageM, stage.nextStageTitle, when).map((text) => (
          <p key={text} className="mt-2 first:mt-0">
            {text}
          </p>
        ))}
      </>
    );
  }
  return <p className="mt-2">{W.nextSteps(ctx)}</p>;
}
