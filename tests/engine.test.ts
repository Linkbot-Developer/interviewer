import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "@/lib/csv";
import { templateGuide } from "@/lib/guide/mock";
import { answerFromJobDescription, mockReply } from "@/lib/interview/mock";
import { applyAction, createTagParser, decideDirective, initialState } from "@/lib/interview/state";

const description = "We build a design system in React and TypeScript. The team is fully remote across Europe. You will mentor two junior engineers.";
const guide = templateGuide({ title: "Senior Frontend Engineer", description, seniority: "Senior", lengthMinutes: 15 });
const MIN = 60_000;

describe("round state machine", () => {
  it("forces an advance when the round time budget is used up", () => {
    // Every question of the round has been asked: an unasked must-ask question would keep the round open past its time.
    const state = { ...initialState(), askedInRound: 1, seedIndex: guide.rounds[0]!.questions.length };
    const d = decideDirective(state, guide, guide.rounds[0]!.minutes * MIN, 15);
    expect(d).toMatchObject({ kind: "must_advance", reason: "round_time", toIndex: 1 });
    expect(applyAction(state, d, "stay", 2 * MIN).state.roundIndex).toBe(1);
  });

  it("jumps to the wrap-up when total time is used up, then ends", () => {
    const state = { ...initialState(), roundIndex: 2, roundStartedMs: 14 * MIN, askedInRound: 1, seedIndex: guide.rounds[2]!.questions.length }; // all asked, as above
    const d = decideDirective(state, guide, 15 * MIN, 15);
    expect(d).toMatchObject({ kind: "must_advance", reason: "total_time", toIndex: guide.rounds.length - 1 });
    const wrap = applyAction(state, d, "stay", 15 * MIN).state;
    expect(decideDirective(wrap, guide, 15 * MIN + 1, 15)).toEqual({ kind: "must_end" });
  });

  it("ignores an early advance or end requested by the model", () => {
    const state = { ...initialState(), roundIndex: 1, roundStartedMs: MIN, askedInRound: 1 };
    const d = decideDirective(state, guide, MIN + 1, 15);
    expect(d).toEqual({ kind: "free", canAdvance: false });
    expect(applyAction(state, d, "advance", MIN + 1)).toMatchObject({ applied: "stay", state: { roundIndex: 1, askedInRound: 2 } });
    expect(applyAction(state, d, "end", MIN + 1).state.done).toBe(false);
  });

  it("strips the control tag from a streamed reply", () => {
    const p = createTagParser();
    const out = ["[[adv", "ance]] Thanks.", " Next question?"].map((d) => p.push(d)).join("") + p.flush();
    expect(out).toBe("Thanks. Next question?");
    expect(p.action).toBe("advance");
    const plain = createTagParser();
    expect(plain.push("Hello there") + plain.flush()).toBe("Hello there");
    expect(plain.action).toBe("stay");
  });
});

describe("scripted interviewer", () => {
  const common = { guide, candidateFirstName: "Sam", agencyName: "Acme Talent", jobDescription: description };

  it("probes a vague answer once before moving on", () => {
    const state = { ...initialState(), roundIndex: 1, askedInRound: 1, seedIndex: 1 };
    const probe = mockReply({ ...common, state, directive: { kind: "free", canAdvance: false }, lastAnswer: "I usually just talk to them." });
    expect(probe.text).toMatch(/specific example/);
    const next = mockReply({ ...common, state: { ...state, ...probe.patch }, directive: { kind: "free", canAdvance: false }, lastAnswer: "Still short." });
    expect(next.text).not.toMatch(/specific example/);
  });

  it("answers role questions from the job description only", () => {
    expect(answerFromJobDescription("Is the team remote?", description)).toMatch(/fully remote/);
    expect(answerFromJobDescription("What is the salary range?", description)).toBeNull();
    const state = { ...initialState(), roundIndex: 4, askedInRound: 1 };
    const reply = mockReply({ ...common, state, directive: { kind: "free", canAdvance: true }, lastAnswer: "What is the salary range?" });
    expect(reply.text).toMatch(/doesn't cover that/);
    expect(reply.action).toBe("stay");
  });

  it("never mentions scores when closing", () => {
    const reply = mockReply({ ...common, state: initialState(), directive: { kind: "must_end" }, lastAnswer: "No, thanks." });
    expect(reply.action).toBe("end");
    expect(reply.text).not.toMatch(/score|rating|passed|failed/i);
  });
});

describe("csv export", () => {
  it("escapes delimiters and neutralises formulas", () => {
    expect(csvCell('a "quoted", value')).toBe('"a ""quoted"", value"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell(-3)).toBe("-3");
    expect(toCsv([["name", "score"], ["Sam", 4]])).toBe("name,score\r\nSam,4\r\n");
  });
});
