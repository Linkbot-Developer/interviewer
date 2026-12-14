import { describe, expect, it } from "vitest";
import { addQuestion, issuesByRound, minutesOver, removeQuestion, roundSummary, ruleOf, setQuestionRule, setQuestionText } from "@/components/jobs/guide-rules";
import { guideIssues, type Round } from "@/lib/guide/schema";

const round = (over: Partial<Round> = {}): Round => ({
  id: "r_one",
  type: "behavioral",
  title: "Handling escalations",
  goal: "Find out how the person handles a customer at risk.",
  minutes: 10,
  questions: ["Tell me about a customer who nearly left.", "How do you decide to bring in an engineer?", "What did you change afterwards?"],
  competencies: [{ id: "c_one", name: "Judgement", description: "Knows when to escalate.", weight: 3, rubric: { low: "Escalates late.", mid: "Escalates fairly.", high: "Escalates early." } }],
  ...over,
});

describe("setQuestionText", () => {
  it("moves the rule to the new text so the recruiter's choice survives an edit", () => {
    const r = round({ questionRules: { "How do you decide to bring in an engineer?": { core: false, budgetSeconds: 90 } } });
    const next = setQuestionText(r, 1, "How do you decide when to bring in an engineer?");
    expect(next.questions[1]).toBe("How do you decide when to bring in an engineer?");
    expect(next.questionRules).toEqual({ "How do you decide when to bring in an engineer?": { core: false, budgetSeconds: 90 } });
  });

  it("keeps a rule that another identical question still uses", () => {
    const r = round({ questions: ["Same question here.", "Same question here.", "Another one here."], questionRules: { "Same question here.": { core: false } } });
    const next = setQuestionText(r, 0, "Changed question here.");
    expect(next.questionRules).toEqual({ "Same question here.": { core: false }, "Changed question here.": { core: false } });
  });

  it("leaves a round with no rules without a rules key", () => {
    expect(setQuestionText(round(), 0, "A different first question.").questionRules).toBeUndefined();
  });

  it("passes unknown round fields through", () => {
    const r = { ...round(), maxProbesPerQuestion: 2, somethingNew: { a: 1 } } as Round;
    const next = setQuestionText(r, 0, "A different first question.") as Round & { somethingNew: unknown };
    expect(next.maxProbesPerQuestion).toBe(2);
    expect(next.somethingNew).toEqual({ a: 1 });
  });
});

describe("removeQuestion", () => {
  it("drops the question and its rule", () => {
    const r = round({ questions: [...round().questions, "A fourth question here."], questionRules: { "A fourth question here.": { budgetSeconds: 60 }, "What did you change afterwards?": { core: false } } });
    const next = removeQuestion(r, 3);
    expect(next.questions).toHaveLength(3);
    expect(next.questionRules).toEqual({ "What did you change afterwards?": { core: false } });
  });

  it("removes the rules key once nothing is left in it", () => {
    const r = round({ questions: [...round().questions, "A fourth question here."], questionRules: { "A fourth question here.": { budgetSeconds: 60 } } });
    expect("questionRules" in removeQuestion(r, 3)).toBe(false);
  });
});

describe("addQuestion", () => {
  it("appends a blank question and leaves the rules alone", () => {
    const r = round({ questionRules: { "What did you change afterwards?": { core: false } } });
    const next = addQuestion(r);
    expect(next.questions).toHaveLength(4);
    expect(next.questionRules).toEqual(r.questionRules);
  });
});

describe("ruleOf and setQuestionRule", () => {
  it("reads defaults for a question with no rule: core and must-ask, with the round's share of time", () => {
    expect(ruleOf(round(), 0)).toEqual({ core: true, mustAsk: true, budgetSeconds: 200 });
  });

  it("unticking core also clears must-ask, so the server never sees must-ask on an optional question", () => {
    const next = setQuestionRule(round(), 0, { core: false });
    expect(next.questionRules?.["Tell me about a customer who nearly left."]).toMatchObject({ core: false, mustAsk: false });
    expect(guideIssues({ rounds: [next, round({ id: "r_two", type: "wrap_up", competencies: [], title: "Wrap-up" }), round({ id: "r_three", title: "Third", competencies: [] })] }, 30).join(" ")).not.toContain("only a core question can be must-ask");
  });

  it("ticking core again restores must-ask, the default", () => {
    const off = setQuestionRule(round(), 0, { core: false });
    expect(ruleOf(setQuestionRule(off, 0, { core: true }), 0)).toMatchObject({ core: true, mustAsk: true });
  });

  it("stores a time budget and drops it when cleared", () => {
    const set = setQuestionRule(round(), 1, { budgetSeconds: 120 });
    expect(ruleOf(set, 1).budgetSeconds).toBe(120);
    const cleared = setQuestionRule(set, 1, { budgetSeconds: null });
    expect(ruleOf(cleared, 1).budgetSeconds).toBe(200);
    expect(cleared.questionRules?.["How do you decide to bring in an engineer?"]?.budgetSeconds).toBeUndefined();
  });
});

describe("minutesOver and roundSummary", () => {
  it("says by how much the plan is over, or null", () => {
    expect(minutesOver(34, 30)).toBe(4);
    expect(minutesOver(30, 30)).toBeNull();
    expect(minutesOver(12, 30)).toBeNull();
  });

  it("summarises a round in one line with plurals", () => {
    expect(roundSummary(round())).toBe("10 min · 3 questions · 1 competency");
    expect(roundSummary(round({ minutes: 1, competencies: [], questions: ["Only one question?"] }))).toBe("1 min · 1 question · no competencies");
  });
});

describe("issuesByRound", () => {
  it("files each issue under its round and keeps the rest as general", () => {
    const out = issuesByRound([
      "Round 2: the must-ask questions need 400 s but the round only has 5 min",
      "Round 2, question 1: only a core question can be must-ask",
      "Round 1, questions: needs at least 3 entries",
      "Round time budgets add up to 34 min, which is over the 30 min interview length",
      "The last round must be the wrap-up",
    ]);
    expect(out.byRound.get(2)).toHaveLength(2);
    expect(out.byRound.get(1)).toEqual(["Round 1, questions: needs at least 3 entries"]);
    expect(out.general).toEqual(["Round time budgets add up to 34 min, which is over the 30 min interview length", "The last round must be the wrap-up"]);
  });
});
