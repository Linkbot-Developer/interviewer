import type { PipelineRow } from "@/lib/stages/types";

type PipelineStage = PipelineRow["stages"][number];

export const guideRound = (id: string, type: string, minutes = 5) => ({
  id,
  type,
  title: id,
  goal: "g",
  minutes,
  questions: ["a", "b", "c"],
  competencies: [{ id: `${id}-c`, name: `${id} skill`, description: "d", weight: 3, rubric: { low: "l", mid: "m", high: "h" } }],
});

export const pipelineStage = (n: number, state: PipelineStage["state"], extra: Partial<PipelineStage> = {}) => ({
  n,
  title: ["Screen", "Deep dive", "Final"][n - 1]!,
  kind: "ai" as const,
  state,
  linkState: "sent" as const,
  candidateId: `c${n}`,
  ...extra,
});

export const pipelineRow = (over: Partial<PipelineRow>): PipelineRow => ({
  applicationId: "a1",
  name: "Priya Raman",
  email: "priya@example.com",
  status: "active",
  stages: [pipelineStage(1, "completed"), pipelineStage(2, "planned"), pipelineStage(3, "planned")],
  waitingOn: "recruiter",
  nextAction: "advance",
  ...over,
});
