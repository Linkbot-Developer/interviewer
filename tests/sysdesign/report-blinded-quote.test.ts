// The model reads the transcript with the candidate's name blinded, so a quote it copies from a turn where the candidate
// said their own name contains "[candidate]". That quote is verbatim from what the model saw and must still count.
import { describe, expect, it } from "vitest";
import { templateGuide } from "@/lib/guide/mock";
import { assembleReport } from "@/lib/report/generate";
import type { Report } from "@/lib/report/schema";

const guide = templateGuide({ title: "Engineer", description: "Services.", seniority: "Senior", lengthMinutes: 30 });
const id = guide.rounds[0]!.competencies[0]!.id;
const history = [
  { seq: 1, role: "interviewer" as const, text: "Tell me about a project.", durationMs: null },
  { seq: 2, role: "candidate" as const, text: "I am Will Hope and I led the billing migration across four teams.", durationMs: null },
];
const draft = (quote: string): Report => ({
  summary: "Covered one project.",
  competencies: [{ competencyId: id, score: 4, rationale: "Clear ownership.", evidence: [{ quote }] }],
  strengths: [],
  gaps: [],
});

describe("assembleReport with a blinded transcript", () => {
  it("keeps the score when the quote was copied from the blinded text", () => {
    const stored = assembleReport(draft("I am [candidate] [candidate] and I led the billing migration"), guide, history, false, "Will Hope");
    const c = stored.competencies.find((x) => x.competencyId === id)!;
    expect(c.evidence[0]).toMatchObject({ verified: true, turnSeq: 2 });
    expect(c.score).toBe(4);
  });

  it("still withholds a score for an invented quote", () => {
    const stored = assembleReport(draft("I single-handedly rebuilt the whole payments platform"), guide, history, false, "Will Hope");
    expect(stored.competencies.find((x) => x.competencyId === id)!.score).toBeNull();
  });
});
