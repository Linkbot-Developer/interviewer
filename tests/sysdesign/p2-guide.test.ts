// Guide question rules: old stored guides, the question plan and its validation, and Anna's approved goodbye.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { templateGuide } from "@/lib/guide/mock";
import { normalizeGuide } from "@/lib/guide/normalize";
import { MAX_CORE_QUESTIONS_PER_ROUND, guideIssues, guideSchema, questionPlan } from "@/lib/guide/schema";
import { closingLine, closingStatement } from "@/lib/interview/fixed-lines";
import { mockReply } from "@/lib/interview/mock";
import { turnPrompt } from "@/lib/interview/prompt";
import { initialState } from "@/lib/interview/state";
import { BEHAVIORAL, LONG_ANSWER, MIN, description, fresh, inRound, job, oldGuide, turn, withRules } from "./p2-guide-fixtures";

describe("old guides keep working (stored JSON has none of the new keys)", () => {
  it("parses, and re-saving the parsed guide changes nothing", () => {
    const old = oldGuide();
    const parsed = guideSchema.parse(old);
    expect(parsed).toEqual(old);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(old));
    expect(guideIssues(old, job.lengthMinutes)).toEqual([]);
  });

  it("reads as: every question is core and must-ask, probes 1, budget = round time / questions", () => {
    const round = oldGuide().rounds[BEHAVIORAL]!;
    const plan = questionPlan(round);
    expect(plan.map((q) => q.text)).toEqual(round.questions);
    expect(plan.every((q) => q.core && q.mustAsk)).toBe(true);
    expect(plan.map((q) => q.budgetSeconds)).toEqual(round.questions.map(() => Math.floor((round.minutes * 60) / round.questions.length)));
  });

  it("asks every question of a scored round, verbatim and in order, then moves on", () => {
    const guide = oldGuide();
    const round = guide.rounds[BEHAVIORAL]!;
    let state = inRound(BEHAVIORAL, { roundStartedMs: 0, askedInRound: 1, seedIndex: 1 });
    const asked: string[] = [round.questions[0]!];
    for (let guard = 0; guard < 20; guard++) {
      const t = turn(guide, state, 2 * MIN, LONG_ANSWER);
      if (t.step.kind === "core") asked.push(t.step.question);
      else {
        expect(t.directive).toMatchObject({ kind: "must_advance", reason: "plan_complete", toIndex: BEHAVIORAL + 1 });
        break;
      }
      state = t.next;
    }
    expect(asked).toEqual(round.questions);
  });
});

describe("question plan defaults and the new validation", () => {
  it("applies explicit rules by question text, ignores rules for questions that no longer exist, and a non-core question is never must-ask", () => {
    const base = fresh();
    const g = withRules(base, BEHAVIORAL, [{ core: true, mustAsk: false, budgetSeconds: 50 }, { core: false, mustAsk: true }]);
    g.rounds[BEHAVIORAL]!.questionRules!["A question that was deleted from the guide?"] = { core: false };
    const plan = questionPlan(g.rounds[BEHAVIORAL]!);
    expect(plan[0]).toMatchObject({ core: true, mustAsk: false, budgetSeconds: 50 });
    expect(plan[1]).toMatchObject({ core: false, mustAsk: false });
    expect(plan[2]).toMatchObject({ core: true, mustAsk: true });
  });

  it("flags a must-ask set that cannot fit the round, but the stored guide still parses", () => {
    const g = fresh();
    const round = g.rounds[BEHAVIORAL]!;
    round.questionRules = Object.fromEntries(round.questions.map((q) => [q, { core: true, mustAsk: true, budgetSeconds: Math.min(900, round.minutes * 60) }]));
    expect(guideSchema.safeParse(g).success).toBe(true);
    expect(guideIssues(g, job.lengthMinutes).join("\n")).toMatch(/Round 2: the must-ask questions need \d+ s but the round only has \d+ min/);
  });

  it("flags question budgets that add up to more than the round, and too many core questions", () => {
    const g = fresh();
    const round = g.rounds[BEHAVIORAL]!;
    round.questionRules = Object.fromEntries(round.questions.map((q) => [q, { core: true, mustAsk: false, budgetSeconds: Math.min(900, round.minutes * 60) }]));
    expect(guideIssues(g, job.lengthMinutes).join("\n")).toMatch(/Round 2: the question time budgets add up to \d+ s, more than the round's \d+ min/);

    const many = fresh();
    many.rounds[BEHAVIORAL]!.questions = Array.from({ length: MAX_CORE_QUESTIONS_PER_ROUND + 1 }, (_, i) => `Question number ${i + 1}, tell me more?`);
    many.rounds[BEHAVIORAL]!.questionRules = undefined;
    expect(guideIssues(many, job.lengthMinutes).join("\n")).toContain(`Round 2: ${MAX_CORE_QUESTIONS_PER_ROUND + 1} core questions; at most ${MAX_CORE_QUESTIONS_PER_ROUND} are allowed`);
  });

  it("flags must-ask on a question that is not core", () => {
    const g = withRules(fresh(), BEHAVIORAL, [{ core: false, mustAsk: true }]);
    expect(guideIssues(g, job.lengthMinutes).join("\n")).toContain("Round 2, question 1: only a core question can be must-ask");
  });

  it("rejects out-of-range rule values", () => {
    expect(guideSchema.safeParse(withRules(fresh(), BEHAVIORAL, [{ budgetSeconds: 3 }])).success).toBe(false);
    expect(guideSchema.safeParse(withRules(fresh(), BEHAVIORAL, [], 5)).success).toBe(false);
  });

  it("generation and the template produce the new fields, pass validation at every length, and make the first scored question must-ask", () => {
    for (const lengthMinutes of [15, 30, 45]) {
      const guide = templateGuide({ ...job, lengthMinutes });
      expect(guideIssues(guide, lengthMinutes)).toEqual([]);
      guide.rounds.forEach((round, i) => {
        if (round.type === "candidate_questions" || round.type === "wrap_up") {
          expect(round.questionRules).toBeUndefined();
          return;
        }
        const plan = questionPlan(round);
        expect(round.maxProbesPerQuestion, `round ${i + 1}`).toBe(1);
        expect(plan.map((q) => q.mustAsk)).toEqual(plan.map((_, k) => k === 0));
        expect(plan.every((q) => q.core)).toBe(true);
        expect(Object.keys(round.questionRules ?? {})).toEqual(round.questions);
      });
    }
    const draft = {
      rounds: [
        { type: "intro" as const, title: "Intro", goal: "Say hello and confirm background.", minutes: 5, questions: ["Tell me about yourself and your background?", "Why this role in particular?", "What do you want next?"], competencies: [{ name: "Fit", description: "Fits the role well.", weight: 3, rubric: { low: "Vague answers.", mid: "Some detail.", high: "Specific and clear." } }] },
        { type: "wrap_up" as const, title: "Wrap-up", goal: "Close the interview politely.", minutes: 5, questions: ["Anything to add before we finish?", "Anything to clarify from earlier?", "Anything for the team to know?"], competencies: [] },
        { type: "behavioral" as const, title: "Past", goal: "Collect examples of past behaviour.", minutes: 10, questions: ["Describe a conflict you resolved.", "Describe a failure you learned from.", "Describe a time you led."], competencies: [{ name: "Ownership", description: "Owns outcomes fully.", weight: 3, rubric: { low: "Blames others.", mid: "Some ownership.", high: "Full ownership shown." } }] },
      ],
    };
    expect(guideIssues(normalizeGuide(draft, 20), 20)).toEqual([]);
  });
});

describe("goodbye wording", () => {
  const approved = () => {
    const file = readFileSync(path.resolve(import.meta.dirname, "../../.mission/uiux/artifacts/legal/approved-wording.md"), "utf8");
    const section = file.slice(file.indexOf("### D2 "));
    const match = /APPROVED default[^\n]*\n>\s*\*\*What happens next:\*\*\s*([^\n]+)/.exec(section);
    if (!match) throw new Error("approved-wording.md section D2 changed shape: update this test and prompt.ts together");
    const sentence = match[1]!.trim().replace("{agency}", "Acme Talent");
    return sentence.charAt(0).toUpperCase() + sentence.slice(1);
  };

  it("is the approved D2 text (read from the file at test time)", () => {
    expect(closingStatement("Acme Talent")).toBe(approved());
  });

  it("is what the scripted interviewer says, and promises no contact for everyone", () => {
    const guide = fresh();
    const reply = mockReply({ guide, state: initialState(), directive: { kind: "must_end" }, lastAnswer: "No.", candidateFirstName: "Sam", agencyName: "Acme Talent", jobDescription: description });
    expect(reply.text).toContain(approved());
    expect(reply.text).not.toMatch(/contact you about next steps/i);
    expect(reply.text).not.toMatch(/score|rating|passed|failed/i);
  });

  it("is not left to a model: no prompt promises contact, and the engine says the fixed line", () => {
    const text = turnPrompt(fresh(), initialState(), { kind: "must_end" }, "Sam");
    expect(text).not.toMatch(/contact them about next steps/i);
    expect(closingLine("Sam", "Acme Talent")).toBe(`Thank you, Sam. That brings us to the end of the interview. ${approved()} Goodbye for now.`);
  });
});
