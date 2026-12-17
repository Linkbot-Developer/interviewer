// The directive and step the interviewer takes from the question plan: core questions in order, probes, skips and time budgets.
import { describe, expect, it } from "vitest";
import { planStep } from "@/lib/interview/plan";
import { MUST_ASK_OVERRUN, applyAction, decideDirective } from "@/lib/interview/state";
import { BEHAVIORAL, LONG_ANSWER, MIN, fresh, inRound, job, oldGuide, turn, withRules } from "./p2-guide-fixtures";

describe("directive and step: the interviewer follows the plan", () => {
  it("gives the same next directive and step for the same transcript state (golden)", () => {
    const guide = fresh();
    const state = inRound(BEHAVIORAL, { roundStartedMs: 0 });
    const a = turn(guide, state, 90_000, LONG_ANSWER);
    const b = turn(structuredClone(guide), structuredClone(state), 90_000, LONG_ANSWER);
    expect(a).toEqual(b);
    expect(a.directive).toEqual({ kind: "free", canAdvance: false });
    expect(a.step).toEqual({ kind: "core", index: 1, question: guide.rounds[BEHAVIORAL]!.questions[1], skipped: [], redirect: guide.rounds[BEHAVIORAL]!.questions[0] });
    expect(a.next).toMatchObject({ seedIndex: 2, askedInRound: 2, followUps: 0 });
  });

  it("probes by rule: at most maxProbesPerQuestion per core question (0, 1 and 2)", () => {
    for (const max of [0, 1, 2]) {
      const guide = withRules(fresh(), BEHAVIORAL, [], max);
      let state = inRound(BEHAVIORAL);
      let probes = 0;
      for (let guard = 0; guard < 6; guard++) {
        const t = turn(guide, state, MIN, "Short answer.");
        if (t.step.kind !== "probe") {
          expect(t.step.kind).toBe("core");
          break;
        }
        probes += 1;
        state = t.next;
      }
      expect(probes, `max ${max}`).toBe(max);
    }
  });

  it("a long answer without figures gets no probe; a figure in a long answer does, once", () => {
    const guide = fresh();
    expect(turn(guide, inRound(BEHAVIORAL), MIN, LONG_ANSWER).step.kind).toBe("core");
    const withFigure = `${LONG_ANSWER} and we cut the release time by 40% in the end`;
    const first = turn(guide, inRound(BEHAVIORAL), MIN, withFigure);
    expect(first.step.kind).toBe("probe");
    expect(first.next).toMatchObject({ followUps: 1, askedInRound: 2, seedIndex: 1 });
    expect(turn(guide, first.next, MIN, withFigure).step.kind).toBe("core");
  });

  it("answers a candidate's question about the role (at most twice), then returns to the same question word for word", () => {
    const guide = fresh();
    const pending = guide.rounds[BEHAVIORAL]!.questions[0]!;
    let state = inRound(BEHAVIORAL);
    for (let n = 0; n < 2; n++) {
      const t = turn(guide, state, MIN, "Is the team remote?");
      expect(t.step).toEqual({ kind: "answer", question: pending });
      expect(t.next.seedIndex).toBe(1);
      state = t.next;
    }
    expect(turn(guide, state, MIN, "Is the team remote?").step.kind).not.toBe("answer");
  });

  it("asks must-ask questions even after the round's time is up, then closes the round", () => {
    const guide = withRules(fresh(), BEHAVIORAL, [{ mustAsk: true }, { mustAsk: true }, { mustAsk: false }, { mustAsk: false }]);
    const round = guide.rounds[BEHAVIORAL]!;
    const overdue = round.minutes * MIN + 5_000;
    const second = turn(guide, inRound(BEHAVIORAL), overdue, LONG_ANSWER);
    expect(second.directive).toEqual({ kind: "free", canAdvance: false });
    expect(second.step).toMatchObject({ kind: "core", index: 1, question: round.questions[1] });
    const closing = turn(guide, second.next, overdue + 30_000, LONG_ANSWER);
    expect(closing.directive).toMatchObject({ kind: "must_advance", reason: "round_time", toIndex: BEHAVIORAL + 1 });
    expect(closing.next.roundIndex).toBe(BEHAVIORAL + 1);
    expect(closing.next.skipped).toEqual([
      { roundId: round.id, question: round.questions[2], mustAsk: false, reason: "short_on_time" },
      { roundId: round.id, question: round.questions[3], mustAsk: false, reason: "short_on_time" },
    ]);
  });

  it("skips a core question that is not must-ask when the time left cannot cover it plus the must-ask ones after it, and records it", () => {
    const guide = withRules(fresh(), BEHAVIORAL, [{ mustAsk: true, budgetSeconds: 60 }, { mustAsk: false, budgetSeconds: 60 }, { mustAsk: true, budgetSeconds: 60 }, { core: false, budgetSeconds: 60 }]);
    const round = guide.rounds[BEHAVIORAL]!;
    const nearlyOut = round.minutes * MIN - 100_000;
    const t = turn(guide, inRound(BEHAVIORAL), nearlyOut, LONG_ANSWER);
    expect(t.step).toEqual({ kind: "core", index: 2, question: round.questions[2], skipped: [1], redirect: round.questions[0] });
    expect(t.next.skipped).toEqual([{ roundId: round.id, question: round.questions[1], mustAsk: false, reason: "short_on_time" }]);
    expect(t.next.seedIndex).toBe(3);
  });

  it("drops a non-core question silently when time is short: it is optional, so nothing is recorded", () => {
    const guide = withRules(fresh(), BEHAVIORAL, [{ mustAsk: true }, { core: false, budgetSeconds: 600 }, { core: false, budgetSeconds: 600 }, { core: false, budgetSeconds: 600 }]);
    const round = guide.rounds[BEHAVIORAL]!;
    const t = turn(guide, inRound(BEHAVIORAL), round.minutes * MIN - 20_000, LONG_ANSWER);
    expect(t.directive).toMatchObject({ kind: "must_advance", reason: "plan_complete" });
    expect(t.next.skipped ?? []).toEqual([]);
  });

  it("keeps asking must-ask questions when the whole interview has run out, up to the overrun cap, then skips them and says so", () => {
    const guide = oldGuide();
    const round = guide.rounds[BEHAVIORAL]!;
    const over = job.lengthMinutes * MIN + 10_000;
    expect(turn(guide, inRound(BEHAVIORAL, { roundStartedMs: 0 }), over, LONG_ANSWER).step.kind).toBe("core");

    const capped = turn(guide, inRound(BEHAVIORAL), job.lengthMinutes * MIN * MUST_ASK_OVERRUN + 1, LONG_ANSWER);
    expect(capped.directive).toMatchObject({ kind: "must_advance", reason: "total_time", toIndex: guide.rounds.length - 1 });
    const skippedRounds = new Set(capped.next.skipped!.map((s) => s.roundId));
    expect(skippedRounds).toEqual(new Set([round.id, guide.rounds[2]!.id, guide.rounds[3]!.id]));
    expect(capped.next.skipped!.every((s) => s.reason === "total_time")).toBe(true);
    expect(capped.next.skipped!.filter((s) => s.roundId === round.id).map((s) => s.question)).toEqual(round.questions.slice(1));
  });

  it("[[advance]] and [[end]] from the model change nothing in a planned round", () => {
    const guide = fresh();
    const state = inRound(BEHAVIORAL);
    const directive = decideDirective(state, guide, MIN, 45, 1, LONG_ANSWER);
    const step = planStep({ state, guide, directive, lastAnswer: LONG_ANSWER, activeMs: MIN, lengthMinutes: 45, timeScale: 1 });
    for (const asked of ["advance", "end"] as const) {
      const r = applyAction(state, directive, asked, MIN, { guide, step });
      expect(r.applied).toBe("stay");
      expect(r.state).toMatchObject({ roundIndex: BEHAVIORAL, done: false });
    }
  });

  it("leaves the unscored rounds (candidate questions, wrap-up) to the model as before", () => {
    const guide = fresh();
    const cq = guide.rounds.findIndex((r) => r.type === "candidate_questions");
    const state = inRound(cq);
    const directive = decideDirective(state, guide, MIN, 45, 1, "What is the salary?");
    expect(directive).toEqual({ kind: "free", canAdvance: true });
    expect(planStep({ state, guide, directive, lastAnswer: "What is the salary?", activeMs: MIN, lengthMinutes: 45, timeScale: 1 }).kind).toBe("legacy");
  });
});

describe("extra time (timeFactor) still scales the budgets the plan uses", () => {
  const standard = { length: 30, timeScale: 1 };
  const extra = { length: 45, timeScale: 1.5 };

  it("(a) the round budget: time left for an optional core question, and the budget it needs, both scale", () => {
    const guide = withRules(fresh(), BEHAVIORAL, [{ mustAsk: true, budgetSeconds: 60 }, { mustAsk: false, budgetSeconds: 60 }, { core: false }, { core: false }]);
    const round = guide.rounds[BEHAVIORAL]!;
    const at = round.minutes * MIN - 30_000;
    const normal = turn(guide, inRound(BEHAVIORAL), at, LONG_ANSWER, standard);
    expect(normal.directive).toMatchObject({ kind: "must_advance", reason: "plan_complete" });
    const stretched = turn(guide, inRound(BEHAVIORAL), at, LONG_ANSWER, extra);
    expect(stretched.step).toMatchObject({ kind: "core", index: 1 });
    expect(turn(guide, inRound(BEHAVIORAL), round.minutes * MIN * 1.5 + 1, LONG_ANSWER, extra).directive).toMatchObject({ kind: "must_advance", reason: "round_time" });
  });

  it("(b) the total budget and the must-ask safety cap scale with the allowance", () => {
    const guide = oldGuide();
    const state = inRound(BEHAVIORAL, { roundStartedMs: 0 });
    const cap = (minutes: number) => minutes * MIN * MUST_ASK_OVERRUN;
    expect(turn(guide, state, cap(standard.length) - 1, LONG_ANSWER, standard).directive.kind).toBe("free");
    expect(turn(guide, state, cap(standard.length) + 1, LONG_ANSWER, standard).directive).toMatchObject({ kind: "must_advance", reason: "total_time" });
    expect(turn(guide, state, cap(standard.length) + 1, LONG_ANSWER, extra).directive.kind).toBe("free");
    expect(turn(guide, state, cap(extra.length) - 1, LONG_ANSWER, extra).directive.kind).toBe("free");
    expect(turn(guide, state, cap(extra.length) + 1, LONG_ANSWER, extra).directive).toMatchObject({ kind: "must_advance", reason: "total_time" });
  });
});
