import { describe, expect, it } from "vitest";
import { recentOpeners, stablePrompt, turnPrompt } from "@/lib/interview/prompt";
import { freshGuide, inBehavioralRound, job } from "./fixtures";

describe("the instructions the model is given", () => {
  const g = freshGuide();
  const stable = stablePrompt({ ...job, id: "j", language: "en-US" } as never, g, "Acme");
  it("keep the rule that the guide's questions are never the model's", () => {
    expect(stable).toContain("Never ask, reword, skip or repeat them yourself");
    expect(stable).toContain("If the job description does not contain the answer");
  });
  it("cover the situations that do not fit a plain answer", () => {
    for (const needle of [
      "Answers something else, or goes off on a tangent",
      "Says they do not know or have not done it",
      "Asks what your question meant",
      "how they are doing",
      "Asks if you are a person",
      "Shares something personal",
      "Seems overwhelmed or upset",
      "Says they want to stop or leave",
      "Is rude, swears",
      "Names a client, colleague or private company details",
      "Answers in another language",
      "Mentions a problem with sound",
    ]) {
      expect(stable, needle).toContain(needle);
    }
  });
  it("never ask the model to judge, praise or guess a feeling", () => {
    expect(stable).toMatch(/never judge it/);
    expect(stable).toMatch(/Never repeat the name of a person, company, client, product or code name/);
    expect(stable).toMatch(/do not describe how they feel, do not say you are sorry to hear it and do not guess at a cause/i);
    expect(stable).toMatch(/Never use "Lovely", "Glad that helped", "sorry to hear"/);
  });
  it("tell a guide-question lead-in what comes next without letting it say it", () => {
    const prompt = turnPrompt(g, inBehavioralRound(), { kind: "free", canAdvance: false }, "Sam", { kind: "core", index: 1, question: "What did you ship?", skipped: [] }, null, ["Thanks for", "Understood"]);
    expect(prompt).toContain("What did you ship?");
    expect(prompt).toContain("never say it, reword it or hint at it");
    expect(prompt).toContain('"Thanks for", "Understood"');
  });
  it("collect the first words of the last interviewer lines", () => {
    const turnsIn = [
      { role: "interviewer", text: "Thank you. First question?" },
      { role: "candidate", text: "answer" },
      { role: "interviewer", text: "Understood, thank you. Next?" },
      { role: "interviewer", text: "Thank you. Third?" },
    ] as never;
    expect(recentOpeners(turnsIn)).toEqual(["Thank you", "Understood"]);
  });
});
