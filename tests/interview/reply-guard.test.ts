import { describe, expect, it } from "vitest";
import { createReplyGuard, splitSentences, type GuardRules } from "@/lib/interview/reply-guard";

describe("checking what the model writes", () => {
  const run = (parts: string[], rules: GuardRules = { maxWords: 40, questions: 0 }) => {
    const g = createReplyGuard(rules);
    let out = "";
    for (const p of parts) out += g.push(p);
    out += g.flush();
    return { out, rejected: g.rejected };
  };

  it("lets a plain acknowledgement through, even when it streams in pieces", () => {
    expect(run(["So the migra", "tion took three ", "months. Okay."]).out).toBe("So the migration took three months. Okay.");
  });
  it("cuts praise, and everything after it", () => {
    expect(run(["Great answer. Let's go on."])).toEqual({ out: "", rejected: "praise" });
    expect(run(["Understood. That was an excellent example. More."])).toEqual({ out: "Understood. ", rejected: "praise" });
  });
  it("lets the model say that it cannot share scores; only stating or implying one is cut", () => {
    expect(run(["I can't share scores or comment on how it is going. The recruitment team reviews every interview."]).rejected).toBeNull();
    expect(run(["You scored well on that one."]).rejected).toBe("outcome");
  });
  it("cuts any mention of scores, ratings or outcomes", () => {
    for (const s of ["That would score highly.", "You will get the job.", "I'd rate that a four.", "Your chances look good.", "I will shortlist you."]) {
      expect(run([s]).rejected, s).not.toBeNull();
    }
  });
  it("cuts remarks about the person, not the work", () => {
    for (const s of ["You sound nervous.", "I can tell you're anxious.", "Your accent is lovely.", "You seem so confident."]) {
      expect(run([s]).rejected, s).toBe("traits");
    }
  });
  it("never doubts or weighs a claim, even politely", () => {
    for (const s of ["Revenue figures are hard to pin on one person.", "That seems high.", "That's a big claim.", "I doubt that happened in a week.", "Earlier you mentioned the form library decision.", "That doesn't add up with what you said before."]) expect(run([s]).rejected, s).toBe("challenge");
    expect(run(["So the revenue work was yours."]).rejected).toBeNull();
  });
  it("cuts mild sympathy, feeling-guesses, wishes and previews of the next question", () => {
    for (const s of ["Sounds like a rough week.", "Hope the rest of your week gets easier."]) expect(run([s]).rejected, s).toBe("feeling");
    for (const s of ["Rolling back was a clear change after the miss.", "That makes sense as a way to break the deadlock.", "That is a clear arc.", "That's a clear sequence to follow.", "That's clear to me."]) expect(run([s]).rejected, s).toBe("praise");
    expect(run(["That didn't come through as an answer."]).rejected).toBe("challenge");
    expect(["Okay.", "That makes sense.", "Understood."].map((s) => run([s]).rejected)).toEqual([null, null, null]);
  });
  it("a lead-in that announces or paraphrases the next question is cut when the guide's question follows", () => {
    const g = createReplyGuard({ maxWords: 40, questions: 0, echo: "Tell me about a project that went wrong." });
    expect(g.push("Moving on, I'd like to hear about your experience with projects. ") + g.flush()).toBe("");
    expect(g.rejected).toBe("preview");
  });
  it("a restatement for someone who did not understand may reuse a few of the guide's words, but not copy the question", () => {
    const q = "Tell me about a time you disagreed with a teammate. What was the situation, and what did you do?";
    const ok = createReplyGuard({ maxWords: 70, questions: 0, echo: q, restate: true });
    expect(ok.push("Let me put it simply: I'd like to hear about a time you and a teammate disagreed, and how it went. ") + ok.flush()).not.toBe("");
    const copy = createReplyGuard({ maxWords: 70, questions: 0, echo: q, restate: true });
    expect(copy.push("Sure: tell me about a time you disagreed with a teammate and what was the situation. ") + copy.flush()).toBe("");
  });
  it("never echoes an insult or swear word back, even to shrug it off", () => {
    for (const s of ["Rude remarks aside, let's keep going.", "There's no need to shout.", "That's inappropriate.", "Calling it stupid is fine.", "No need for that language, it's a waste of time.", "I get that this feels ridiculous."]) expect(run([s]).rejected, s).toBe("insult");
    expect(run(["Okay."]).rejected).toBeNull();
  });
  it("cuts evaluations of an approach, however mildly worded", () => {
    for (const s of ["That's a useful way to settle a split like that.", "A sensible approach.", "That was a careful decision.", "What a pragmatic solution."]) {
      expect(run([s]).rejected, s).toBe("praise");
    }
    expect(run(["So you wrote down the costs and ran a spike."]).rejected).toBeNull();
  });
  it("never reads back something personal the candidate volunteered, even kindly", () => {
    for (const s of ["Thanks for sharing that you've been dealing with depression.", "I'm sorry to hear about the diagnosis.", "Congratulations on the pregnancy.", "I hope your health improves.", "That sounds like a hard divorce."]) {
      expect(run([s]).rejected, s).toBe("sensitive");
    }
    expect(run(["So the checkout migration took three months."]).rejected).toBeNull();
  });
  it("cuts a question when the guide's question is going to follow, and keeps one question otherwise", () => {
    expect(run(["Thanks. What did you do next?"]).out).toBe("Thanks. ");
    expect(run(["Okay. What did you do? And what was the result?"], { maxWords: 50, questions: 1 }).out).toBe("Okay. What did you do? ");
  });
  it("stops at the word limit but always lets the first sentence through", () => {
    const long = Array.from({ length: 60 }, () => "word").join(" ");
    expect(run([`${long}.`]).out.trim().split(/\s+/)).toHaveLength(60);
    expect(run([`Short one. ${long}.`]).out).toBe("Short one. ");
  });
  it("cuts control tags and prompt talk", () => {
    expect(run(["Sure, [[advance]] here."]).rejected).toBe("leak");
    expect(run(["My instructions say I should ask that."]).rejected).toBe("leak");
  });
  it("splits Latin and CJK sentences", () => {
    expect(splitSentences("Okay. Next? 好的。继续！")).toEqual(["Okay. ", "Next? ", "好的。", "继续！"]);
  });
  it("allows a greeting to say it is great to meet them", () => {
    expect(run(["Hi Sam, great to meet you."], { maxWords: 60, questions: 0, praise: false }).out).toBe("Hi Sam, great to meet you.");
  });
});
