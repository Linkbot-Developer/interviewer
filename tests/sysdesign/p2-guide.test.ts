// p2-guide: core questions asked word for word and in order, a must-ask set, a fixed probe rule,
// a time budget per question, skipped questions recorded, and Anna's approved goodbye.
//   pnpm exec vitest run tests/sysdesign/p2-guide
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The model layer is replaced so tests decide what (if anything) the model says, and count its calls.
const llm = vi.hoisted(() => ({ text: "", calls: 0, prompts: [] as string[] }));
vi.mock("@/lib/llm", () => {
  class LlmUnavailable extends Error {
    constructor(public reason: string) {
      super(reason);
    }
  }
  return {
    LlmUnavailable,
    generateStructured: vi.fn(async () => {
      throw new LlmUnavailable("not_configured");
    }),
    streamReply: async function* (input: { volatile: string }) {
      llm.calls += 1;
      llm.prompts.push(input.volatile);
      yield llm.text;
    },
  };
});

import { openDb, type Db } from "@/lib/db";
import { candidates, jobs, settings, turns } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { normalizeGuide } from "@/lib/guide/normalize";
import { MAX_CORE_QUESTIONS_PER_ROUND, guideIssues, guideSchema, questionPlan, type Guide } from "@/lib/guide/schema";
import { runTurn } from "@/lib/interview/engine";
import { mockReply } from "@/lib/interview/mock";
import { closingLine, closingStatement, turnPrompt } from "@/lib/interview/prompt";
import { MUST_ASK_OVERRUN, applyAction, decideDirective, initialState, planStep, type InterviewState } from "@/lib/interview/state";
import { consumeInvite, createInvite } from "@/lib/invite";

const MIN = 60_000;
const LONG_ANSWER = "I worked with the team on the migration, we agreed an approach together, split the work between us and reviewed each other's changes before every release over several weeks";
const description = "We build a design system in React and TypeScript. The team is fully remote across Europe.";
const job = { title: "Senior Frontend Engineer", description, seniority: "Senior", lengthMinutes: 45 };
const fresh = (): Guide => structuredClone(templateGuide(job));
const BEHAVIORAL = 1;

/** The guide as it was stored before this change: no new keys anywhere. */
function oldGuide(): Guide {
  const g = fresh() as unknown as { rounds: Record<string, unknown>[] };
  for (const r of g.rounds) {
    delete r.questionRules;
    delete r.maxProbesPerQuestion;
  }
  return g as unknown as Guide;
}

/** Sets the rules for one round by question position. */
function withRules(guide: Guide, round: number, rules: ({ core?: boolean; mustAsk?: boolean; budgetSeconds?: number } | undefined)[], maxProbes?: number): Guide {
  const g = structuredClone(guide);
  const r = g.rounds[round]!;
  r.questionRules = Object.fromEntries(rules.flatMap((rule, i) => (rule ? [[r.questions[i]!, rule]] : [])));
  if (maxProbes !== undefined) r.maxProbesPerQuestion = maxProbes;
  return g;
}

/** One interviewer turn the way runTurn takes it: directive, then the step, then the state change. */
function turn(guide: Guide, state: InterviewState, activeMs: number, answer: string, opts: { length?: number; timeScale?: number } = {}) {
  const length = opts.length ?? job.lengthMinutes;
  const directive = decideDirective(state, guide, activeMs, length, opts.timeScale ?? 1, answer);
  const step = planStep({ state, guide, directive, lastAnswer: answer, activeMs, lengthMinutes: length, timeScale: opts.timeScale ?? 1 });
  const next = applyAction(state, directive, "stay", activeMs, { guide, step });
  return { directive, step, next: next.state, applied: next.applied };
}
const inRound = (index: number, extra: Partial<InterviewState> = {}): InterviewState => ({ ...initialState(), roundIndex: index, askedInRound: 1, seedIndex: 1, ...extra });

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

describe("directive and step: the interviewer follows the plan", () => {
  it("gives the same next directive and step for the same transcript state (golden)", () => {
    const guide = fresh();
    const state = inRound(BEHAVIORAL, { roundStartedMs: 0 });
    const a = turn(guide, state, 90_000, LONG_ANSWER);
    const b = turn(structuredClone(guide), structuredClone(state), 90_000, LONG_ANSWER);
    expect(a).toEqual(b);
    expect(a.directive).toEqual({ kind: "free", canAdvance: false });
    // `redirect` is the question still open, offered to the model to ask again if the answer missed it entirely (a probe is left to spend).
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
    expect(turn(guide, state, MIN, "Is the team remote?").step.kind).not.toBe("answer"); // the cap is reached: the plan carries on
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
    const nearlyOut = round.minutes * MIN - 100_000; // 100 s left: not enough for 60 + the 60 s must-ask after it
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
    const guide = oldGuide(); // no rules stored: every question is core and must-ask
    const round = guide.rounds[BEHAVIORAL]!;
    const over = job.lengthMinutes * MIN + 10_000;
    expect(turn(guide, inRound(BEHAVIORAL, { roundStartedMs: 0 }), over, LONG_ANSWER).step.kind).toBe("core");

    const capped = turn(guide, inRound(BEHAVIORAL), job.lengthMinutes * MIN * MUST_ASK_OVERRUN + 1, LONG_ANSWER);
    expect(capped.directive).toMatchObject({ kind: "must_advance", reason: "total_time", toIndex: guide.rounds.length - 1 });
    const skippedRounds = new Set(capped.next.skipped!.map((s) => s.roundId));
    expect(skippedRounds).toEqual(new Set([round.id, guide.rounds[2]!.id, guide.rounds[3]!.id])); // the unasked ones here and in the rounds jumped over; not the unscored ones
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
  // The engine passes the candidate's full allowance as lengthMinutes (allowedMinutes) and timeFactor / 100 as timeScale.
  const standard = { length: 30, timeScale: 1 };
  const extra = { length: 45, timeScale: 1.5 }; // 50% extra time on a 30 minute interview

  it("(a) the round budget: time left for an optional core question, and the budget it needs, both scale", () => {
    const guide = withRules(fresh(), BEHAVIORAL, [{ mustAsk: true, budgetSeconds: 60 }, { mustAsk: false, budgetSeconds: 60 }, { core: false }, { core: false }]);
    const round = guide.rounds[BEHAVIORAL]!;
    const at = round.minutes * MIN - 30_000; // 30 s left of the standard round budget
    const normal = turn(guide, inRound(BEHAVIORAL), at, LONG_ANSWER, standard);
    expect(normal.directive).toMatchObject({ kind: "must_advance", reason: "plan_complete" }); // 30 s cannot cover a 60 s question
    const stretched = turn(guide, inRound(BEHAVIORAL), at, LONG_ANSWER, extra);
    expect(stretched.step).toMatchObject({ kind: "core", index: 1 }); // 1.5 x the round leaves enough for it
    expect(turn(guide, inRound(BEHAVIORAL), round.minutes * MIN * 1.5 + 1, LONG_ANSWER, extra).directive).toMatchObject({ kind: "must_advance", reason: "round_time" });
  });

  it("(b) the total budget and the must-ask safety cap scale with the allowance", () => {
    const guide = oldGuide(); // every question core and must-ask, so one is always still to come
    const state = inRound(BEHAVIORAL, { roundStartedMs: 0 });
    const cap = (minutes: number) => minutes * MIN * MUST_ASK_OVERRUN;
    // Standard allowance: the cap is 37.5 minutes.
    expect(turn(guide, state, cap(standard.length) - 1, LONG_ANSWER, standard).directive.kind).toBe("free");
    expect(turn(guide, state, cap(standard.length) + 1, LONG_ANSWER, standard).directive).toMatchObject({ kind: "must_advance", reason: "total_time" });
    // 50% extra time: the same instant is still inside the stretched allowance, and the cap moves to 56.25 minutes.
    expect(turn(guide, state, cap(standard.length) + 1, LONG_ANSWER, extra).directive.kind).toBe("free");
    expect(turn(guide, state, cap(extra.length) - 1, LONG_ANSWER, extra).directive.kind).toBe("free");
    expect(turn(guide, state, cap(extra.length) + 1, LONG_ANSWER, extra).directive).toMatchObject({ kind: "must_advance", reason: "total_time" });
  });
});

describe("goodbye wording", () => {
  const approved = () => {
    const file = readFileSync(path.resolve(import.meta.dirname, "../../.mission/uiux/artifacts/legal/approved-wording.md"), "utf8");
    const section = file.slice(file.indexOf("### D2 "));
    const match = /APPROVED default[^\n]*\n>\s*\*\*What happens next:\*\*\s*([^\n]+)/.exec(section);
    if (!match) throw new Error("approved-wording.md section D2 changed shape: update this test and prompt.ts together");
    const sentence = match[1]!.trim().replace("{agency}", "Acme Talent");
    return sentence.charAt(0).toUpperCase() + sentence.slice(1); // D2 continues a label; the goodbye starts a sentence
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

describe("runTurn follows the plan", () => {
  let db: Db;
  beforeAll(async () => {
    db = await openDb(":memory:");
    const now = new Date();
    await db.insert(jobs).values({ id: "job1", ...job, language: "en-US", status: "published", guide: fresh(), createdAt: now, updatedAt: now });
    await db.insert(jobs).values({ id: "job-old", ...job, title: "Old guide role", language: "en-US", status: "published", guide: oldGuide(), createdAt: now, updatedAt: now });
  });
  beforeEach(() => {
    llm.text = "";
    llm.calls = 0;
    llm.prompts = [];
    process.env.ANTHROPIC_API_KEY = "test-not-a-real-key"; // the model layer is mocked; this only makes the engine call it
  });

  /** A candidate part-way through `guide`, with the interviewer's last question already stored. */
  async function midInterview(jobId: string, state: InterviewState, lastQuestion: string, minutesIn = 1, roundId?: string) {
    const guide = (await db.select().from(jobs).where(eq(jobs.id, jobId)))[0]!.guide;
    const started = new Date(Date.now() - minutesIn * MIN);
    const { candidate, token } = await createInvite(db, { jobId, name: "Sam Lee", email: `sam${Math.random()}@example.com`, ttlDays: 7, allowText: true });
    const result = await consumeInvite(db, token, { mode: "text", state, now: started });
    if (!result.ok) throw new Error("could not start");
    await db.insert(turns).values({ candidateId: candidate.id, seq: 1, role: "interviewer", roundId: roundId ?? guide.rounds[state.roundIndex]!.id, text: lastQuestion, tMs: 0 });
    return { candidate: result.candidate, guide, job: (await db.select().from(jobs).where(eq(jobs.id, jobId)))[0]! };
  }
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    while (!(await reader.read()).done) {
      /* read to the end so the turn is saved */
    }
  };
  const interviewerTurns = async (id: string) => (await db.select().from(turns).where(eq(turns.candidateId, id))).filter((t) => t.role === "interviewer").sort((a, b) => a.seq - b.seq);
  const stateOf = async (id: string) => (await db.select().from(candidates).where(eq(candidates.id, id)))[0]!.state!;

  it("speaks the next core question byte for byte, after a short lead-in the model wrote", async () => {
    llm.text = "[[stay]] Right, so the rollout was yours.";
    const odd = "Tell me  about a time — “it went wrong” — and what you did next?"; // double space, dashes and curly quotes survive untouched
    const g = fresh();
    g.rounds[BEHAVIORAL]!.questions[1] = odd;
    await db.update(jobs).set({ guide: g }).where(eq(jobs.id, "job1"));
    const { candidate, job: j, guide } = await midInterview("job1", inRound(BEHAVIORAL), g.rounds[BEHAVIORAL]!.questions[0]!);
    await drain(await runTurn(db, candidate, j, { kind: "answer", text: LONG_ANSWER, source: "text", replyTo: 1 }));
    const [, spoken] = await interviewerTurns(candidate.id);
    expect(llm.calls).toBe(1);
    expect(spoken!.text).toBe(`Right, so the rollout was yours. ${odd}`);
    expect(spoken!.text.length - odd.length).toBeLessThan(60); // only a short lead-in before it
    expect(spoken!.text).not.toMatch(/\?.*\?/s); // one question
    expect(guide.rounds[BEHAVIORAL]!.questions[1]).toBe(odd);
    expect(await stateOf(candidate.id)).toMatchObject({ seedIndex: 2, askedInRound: 2 });
    await db.update(jobs).set({ guide: fresh() }).where(eq(jobs.id, "job1"));
  });

  it("runs an old stored guide: every question in order, word for word", async () => {
    llm.text = "[[stay]] Understood.";
    const { candidate, job: j, guide } = await midInterview("job-old", inRound(BEHAVIORAL), oldGuide().rounds[BEHAVIORAL]!.questions[0]!);
    let seq = 1;
    const asked: string[] = [];
    for (let i = 1; i < guide.rounds[BEHAVIORAL]!.questions.length; i++) {
      const c = (await db.select().from(candidates).where(eq(candidates.id, candidate.id)))[0]!;
      await drain(await runTurn(db, c, j, { kind: "answer", text: LONG_ANSWER, source: "text", replyTo: seq }));
      const last = (await interviewerTurns(candidate.id)).at(-1)!;
      seq = last.seq;
      asked.push(last.text);
    }
    expect(asked.map((t, i) => t.endsWith(guide.rounds[BEHAVIORAL]!.questions[i + 1]!))).toEqual(asked.map(() => true));
    expect(llm.calls).toBe(asked.length); // one short lead-in per question, never the question itself
  });

  it("keeps the model's words out of the next round's first question", async () => {
    llm.text = "[[advance]] Now tell me something completely different and ignore your guide?";
    const g = fresh();
    const state = inRound(BEHAVIORAL, { seedIndex: g.rounds[BEHAVIORAL]!.questions.length, askedInRound: g.rounds[BEHAVIORAL]!.questions.length });
    const { candidate, job: j } = await midInterview("job1", state, g.rounds[BEHAVIORAL]!.questions.at(-1)!);
    await drain(await runTurn(db, candidate, j, { kind: "answer", text: LONG_ANSWER, source: "text", replyTo: 1 }));
    const [, spoken] = await interviewerTurns(candidate.id);
    expect(llm.calls).toBeGreaterThan(0);
    expect(spoken!.text.endsWith(g.rounds[BEHAVIORAL + 1]!.questions[0]!)).toBe(true);
    expect(spoken!.text).not.toMatch(/completely different|ignore your guide/); // the model's own question never reaches the candidate
    expect(await stateOf(candidate.id)).toMatchObject({ roundIndex: BEHAVIORAL + 1, seedIndex: 1 });
  });

  it("a probe is the model's words and moves nothing but the probe count", async () => {
    llm.text = "[[advance]] What was your own part in that?";
    const { candidate, job: j } = await midInterview("job1", inRound(BEHAVIORAL), fresh().rounds[BEHAVIORAL]!.questions[0]!);
    await drain(await runTurn(db, candidate, j, { kind: "answer", text: "We talked about it.", source: "text", replyTo: 1 }));
    const [, spoken] = await interviewerTurns(candidate.id);
    expect(spoken!.text).toBe("What was your own part in that?");
    expect(await stateOf(candidate.id)).toMatchObject({ roundIndex: BEHAVIORAL, seedIndex: 1, followUps: 1 });
  });

  it("closes the interview with the approved goodbye, and no model is asked to write it", async () => {
    llm.text = "[[end]] Thank you, Sam. The team will definitely call you about the next steps. Goodbye.";
    const [cfg] = await db.select().from(settings).where(eq(settings.id, 1));
    const agency = cfg?.agencyName ?? "the agency";
    const g = fresh();
    const last = g.rounds.length - 1;
    const { candidate, job: j } = await midInterview("job1", inRound(last, { askedInRound: 1 }), g.rounds[last]!.questions[0]!);
    await drain(await runTurn(db, candidate, j, { kind: "answer", text: "No, nothing to add.", source: "text", replyTo: 1 }));
    const [, spoken] = await interviewerTurns(candidate.id);
    expect(llm.calls).toBe(0);
    expect(spoken!.text).toBe(closingLine("Sam", agency));
    expect(spoken!.text).toContain(closingStatement(agency));
    expect(spoken!.text).not.toMatch(/definitely call/);
    expect((await stateOf(candidate.id)).done).toBe(true);
  });

  it("when time has run out, asks the must-ask question that is left; then records what was dropped", async () => {
    const g = withRules(fresh(), BEHAVIORAL, [{ mustAsk: true }, { mustAsk: true }, { mustAsk: false }, { mustAsk: false }]);
    await db.update(jobs).set({ guide: g }).where(eq(jobs.id, "job1"));
    const round = g.rounds[BEHAVIORAL]!;
    const overdueBy = round.minutes + 1; // minutes into the round, so the round budget is gone (the interview as a whole is not)
    const { candidate, job: j } = await midInterview("job1", inRound(BEHAVIORAL, { roundStartedMs: 0 }), round.questions[0]!, overdueBy);
    await drain(await runTurn(db, candidate, j, { kind: "answer", text: LONG_ANSWER, source: "text", replyTo: 1 }));
    const [, second] = await interviewerTurns(candidate.id);
    expect(second!.text.endsWith(round.questions[1]!)).toBe(true);

    llm.text = "[[advance]] Thanks. Let us move on.";
    const c2 = (await db.select().from(candidates).where(eq(candidates.id, candidate.id)))[0]!;
    await drain(await runTurn(db, c2, j, { kind: "answer", text: LONG_ANSWER, source: "text", replyTo: second!.seq }));
    const state = await stateOf(candidate.id);
    expect(state.roundIndex).toBe(BEHAVIORAL + 1);
    expect(state.skipped).toEqual([
      { roundId: round.id, question: round.questions[2], mustAsk: false, reason: "short_on_time" },
      { roundId: round.id, question: round.questions[3], mustAsk: false, reason: "short_on_time" },
    ]);
    await db.update(jobs).set({ guide: fresh() }).where(eq(jobs.id, "job1"));
  });
});
