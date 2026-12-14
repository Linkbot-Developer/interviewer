import { describe, expect, it } from "vitest";
import { templateGuide } from "@/lib/guide/mock";
import { allocateMinutes, normalizeGuide } from "@/lib/guide/normalize";
import { guideIssues, guideSchema, totalMinutes, type Guide } from "@/lib/guide/schema";

const job = { title: "Senior Frontend Engineer", description: "React, TypeScript, accessibility and performance.", seniority: "Senior", lengthMinutes: 30 };
const valid = (): Guide => structuredClone(templateGuide(job));

describe("guide schema", () => {
  it("accepts the template guide and matches the interview length", () => {
    for (const lengthMinutes of [15, 30, 45]) {
      const guide = templateGuide({ ...job, lengthMinutes });
      expect(guideSchema.safeParse(guide).success).toBe(true);
      expect(totalMinutes(guide)).toBe(lengthMinutes);
      expect(guideIssues(guide, lengthMinutes)).toEqual([]);
    }
  });

  it("covers the six round types in order", () => {
    expect(valid().rounds.map((r) => r.type)).toEqual(["intro", "behavioral", "technical", "situational", "candidate_questions", "wrap_up"]);
  });

  it("rejects a round with fewer than 3 or more than 6 seed questions", () => {
    const few = valid();
    few.rounds[1]!.questions = few.rounds[1]!.questions.slice(0, 2);
    expect(guideSchema.safeParse(few).success).toBe(false);
    const many = valid();
    many.rounds[1]!.questions = Array.from({ length: 7 }, (_, i) => `Question number ${i + 1}?`);
    expect(guideSchema.safeParse(many).success).toBe(false);
  });

  it("rejects weights outside 1-5 and missing rubric anchors", () => {
    const heavy = valid();
    heavy.rounds[1]!.competencies[0]!.weight = 6;
    expect(guideSchema.safeParse(heavy).success).toBe(false);
    const noAnchor = valid() as unknown as { rounds: { competencies: { rubric: Record<string, string> }[] }[] };
    delete noAnchor.rounds[1]!.competencies[0]!.rubric.high;
    expect(guideSchema.safeParse(noAnchor).success).toBe(false);
  });

  it("rejects duplicate competency ids and scored candidate-question rounds", () => {
    const dup = valid();
    dup.rounds[2]!.competencies[0]!.id = dup.rounds[1]!.competencies[0]!.id;
    expect(guideSchema.safeParse(dup).success).toBe(false);
    const scoredQa = valid();
    scoredQa.rounds[4]!.competencies = [structuredClone(scoredQa.rounds[1]!.competencies[0]!)];
    scoredQa.rounds[4]!.competencies[0]!.id = "other";
    expect(guideSchema.safeParse(scoredQa).success).toBe(false);
  });

  it("requires at least one scored competency and a wrap-up at the end", () => {
    const none = valid();
    none.rounds.forEach((r) => (r.competencies = []));
    expect(guideSchema.safeParse(none).success).toBe(false);
    const noWrap = valid();
    noWrap.rounds.pop();
    expect(guideSchema.safeParse(noWrap).success).toBe(false);
  });

  it("reports a time budget that exceeds the interview length", () => {
    const over = valid();
    over.rounds[0]!.minutes += 10;
    expect(guideIssues(over, 30).join(" ")).toMatch(/over the 30 min/);
  });

  it("normalises a model draft: ids, order, minutes, unscored rounds", () => {
    const rubric = { low: "Nothing concrete.", mid: "Some detail.", high: "Specific and reasoned." };
    const q = ["First question here?", "Second question here?", "Third question here?"];
    const guide = normalizeGuide(
      {
        rounds: [
          { type: "wrap_up", title: "Close", goal: "Close the interview.", minutes: 1, questions: q, competencies: [{ name: "Should vanish", description: "Not allowed here.", weight: 3, rubric }] },
          { type: "technical", title: "Tech", goal: "Depth in the stack.", minutes: 50, questions: q, competencies: [{ name: "Depth", description: "Technical depth.", weight: 9, rubric }, { name: "Depth", description: "Same name again.", weight: 2.4, rubric }] },
          { type: "intro", title: "Hello", goal: "Warm up the candidate.", minutes: 9, questions: q, competencies: [] },
        ],
      },
      15,
    );
    expect(guide.rounds.map((r) => r.type)).toEqual(["intro", "technical", "wrap_up"]);
    expect(totalMinutes(guide)).toBe(15);
    expect(guide.rounds[2]!.competencies).toEqual([]);
    expect(guide.rounds[1]!.competencies.map((c) => [c.id, c.weight])).toEqual([["depth", 5], ["depth_2", 2]]);
  });

  it("allocates minutes with a floor of one per round", () => {
    expect(allocateMinutes(15, [10, 25, 30, 20, 10, 5]).reduce((a, b) => a + b, 0)).toBe(15);
    expect(Math.min(...allocateMinutes(15, [100, 0, 0, 0, 0, 0]))).toBe(1);
  });
});
