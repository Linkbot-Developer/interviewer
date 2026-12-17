"use client";

import { useEffect, useState } from "react";
import { stageTimes, usableZone, whenWords, type StageTimes } from "./stage-time";
import type { StageContext } from "@/lib/stages/types";
import type { CandidateConfig } from "./types";
import * as W from "./wording";

/** The candidate's own time zone. The first render uses the agency's zone; the browser's zone replaces it after mount. */
export function useCandidateZone(agencyTz: string | undefined): string {
  const [zone, setZone] = useState(agencyTz ?? "UTC");
  useEffect(() => {
    setZone(usableZone(Intl.DateTimeFormat().resolvedOptions().timeZone, agencyTz ?? "UTC"));
  }, [agencyTz]);
  return zone;
}

/** The time strings of this stage's page, or null when the link has no stage or the server gave no time. */
export function useStageTimes(config: CandidateConfig): StageTimes | null {
  const stage = config.stage;
  const zone = useCandidateZone(stage?.agencyTz);
  if (!stage) return null;
  const at = stage.plannedStart ?? stage.windowStart;
  if (at === undefined) return null;
  return stageTimes({ at, opensAt: stage.windowStart, hasPlannedStart: stage.plannedStart !== undefined, candidateTz: zone, agencyTz: stage.agencyTz, agency: config.agencyName });
}

/** "Friday 18 December, 14:00" for `ms` in the candidate's zone. Null without a stage or a time. */
export function useStageWhen(config: CandidateConfig, ms: number | undefined): string | null {
  const zone = useCandidateZone(config.stage?.agencyTz);
  return config.stage && ms !== undefined ? whenWords(ms, zone) : null;
}

export function StageDateBlock({ config, stage }: { config: CandidateConfig; stage: StageContext }) {
  const t = useStageTimes(config);
  if (!t) return null;
  return (
    <div className="mt-6 space-y-1">
      <p className="text-callout text-ink">{t.when}</p>
      <p className="text-caption text-ink-2">
        {t.zoneLine}
        {t.agencyLine ? ` ${t.agencyLine}` : ""}
      </p>
      {(stage.lengthMin !== undefined || t.joinFrom) && (
        <p className="text-caption text-ink-2">
          {stage.lengthMin !== undefined ? `About ${stage.lengthMin} minutes.` : ""}
          {t.joinFrom ? `${stage.lengthMin !== undefined ? " " : ""}You can join from ${t.joinFrom}.` : ""}
        </p>
      )}
    </div>
  );
}

export function StageBlock({ stage }: { stage: StageContext }) {
  return (
    <section aria-labelledby="stage-block" className="mt-8 rounded-control bg-desk p-4">
      <h2 id="stage-block" className="text-title3">
        {W.stageHeading(stage.stageN, stage.stageM, stage.title)}
      </h2>
      <div className="mt-2 space-y-2 text-ink">
        {W.stageBlockLines(stage.stageM, stage.nextStepKind).map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
    </section>
  );
}
