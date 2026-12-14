import { describe, expect, it } from "vitest";
import { templateGuide } from "@/lib/guide/mock";
import { assembleReport } from "@/lib/report/generate";
import { heuristicReport } from "@/lib/report/mock";
import { computeBand, reportSchema, type Report } from "@/lib/report/schema";
import { verifyQuote } from "@/lib/report/verify";

const guide = templateGuide({ title: "Senior Frontend Engineer", description: "React and TypeScript.", seniority: "Senior", lengthMinutes: 30 });
const ids = guide.rounds.flatMap((r) => r.competencies.map((c) => c.id));

const base = (): Report => ({
  summary: "The interview covered past projects and one case question.",
  competencies: [{ competencyId: ids[0]!, score: 4, rationale: "Clear link between experience and role.", evidence: [{ quote: "I led the migration to TypeScript" }] }],
  strengths: ["Concrete examples"],
  gaps: ["Little on testing"],
});

describe("report schema", () => {
  it("accepts a well-formed report", () => {
    expect(reportSchema.safeParse(base()).success).toBe(true);
  });

  it("rejects scores outside 1-5 and non-integers", () => {
    for (const score of [0, 6, 3.5]) {
      const r = base();
      r.competencies[0]!.score = score;
      expect(reportSchema.safeParse(r).success).toBe(false);
    }
  });

  it("requires evidence for a score, allows null score without evidence, caps quotes at two", () => {
    const noEvidence = base();
    noEvidence.competencies[0]!.evidence = [];
    expect(reportSchema.safeParse(noEvidence).success).toBe(false);
    noEvidence.competencies[0]!.score = null;
    expect(reportSchema.safeParse(noEvidence).success).toBe(true);
    const three = base();
    three.competencies[0]!.evidence = [{ quote: "one quote" }, { quote: "two quote" }, { quote: "three quote" }];
    expect(reportSchema.safeParse(three).success).toBe(false);
  });

  it("verifies quotes verbatim against candidate turns only", () => {
    const turns = [{ seq: 2, text: "Well, I led the  migration to TypeScript across four teams." }];
    expect(verifyQuote("“I led the migration to TypeScript”", turns)).toMatchObject({ verified: true, turnSeq: 2 });
    expect(verifyQuote("I managed the migration to TypeScript", turns)).toMatchObject({ verified: false, turnSeq: null });
  });

  it("withholds a score whose quotes are not in the transcript", () => {
    const history = [
      { seq: 1, role: "interviewer" as const, text: "Tell me about a project.", durationMs: null },
      { seq: 2, role: "candidate" as const, text: "I led the migration to TypeScript across four teams.", durationMs: null },
    ];
    const good = assembleReport(base(), guide, history, false);
    expect(good.competencies.find((c) => c.competencyId === ids[0])!.score).toBe(4);
    const invented = base();
    invented.competencies[0]!.evidence = [{ quote: "I single-handedly rebuilt the whole platform" }];
    const stored = assembleReport(invented, guide, history, false);
    const entry = stored.competencies.find((c) => c.competencyId === ids[0])!;
    expect(entry.score).toBeNull();
    expect(entry.evidence[0]!.verified).toBe(false);
    // Every competency in the guide gets an entry, scored or not.
    expect(stored.competencies.map((c) => c.competencyId)).toEqual(ids);
  });

  it("computes the band from weighted scores and reports insufficient coverage", () => {
    const all = (score: number) => ids.map((competencyId) => ({ competencyId, score }));
    expect(computeBand(all(5), guide).band).toBe("strong");
    expect(computeBand(all(3), guide).band).toBe("mixed");
    expect(computeBand(all(1), guide).band).toBe("limited");
    expect(computeBand([{ competencyId: ids[0]!, score: 5 }], guide)).toMatchObject({ band: "insufficient", weightedScore: null });
  });

  it("heuristic demo report is schema-valid and quotes verbatim", () => {
    const turns = guide.rounds.map((r, i) => ({ roundId: r.id, seq: i * 2 + 2, role: "candidate" as const, durationMs: null, text: "I built a dashboard in React that cut load time by 40 percent. As a result the support team stopped escalating slow-page tickets, which we measured over six weeks." }));
    const draft = heuristicReport(guide, turns);
    expect(reportSchema.safeParse(draft).success).toBe(true);
    const stored = assembleReport(draft, guide, turns, true);
    expect(stored.competencies.every((c) => c.evidence.every((e) => e.verified))).toBe(true);
    expect(stored.heuristic).toBe(true);
  });
});
