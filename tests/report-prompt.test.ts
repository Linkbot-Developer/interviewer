import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { allCompetencies, guideSchema } from "@/lib/guide/schema";
import { reportPrompt } from "@/lib/report/generate";

// A seeded interview (23 turns, 6 scored competencies), frozen with its guide so the budget measures this prompt and nothing else.
const fixture = z
  .object({
    job: z.object({ title: z.string(), seniority: z.string(), guide: guideSchema }),
    candidateName: z.string(),
    turns: z.array(z.object({ seq: z.number(), role: z.enum(["interviewer", "candidate"]), text: z.string() })),
  })
  .parse(JSON.parse(readFileSync(path.join(import.meta.dirname, "fixtures/report-prompt-transcript.json"), "utf8")));

const { system, prompt } = reportPrompt(fixture.job, fixture.candidateName, fixture.turns);
const transcript = prompt.slice(prompt.indexOf("<transcript>\n") + "<transcript>\n".length, prompt.indexOf("\n</transcript>")).split("\n");

// Set REPORT_PROMPT_OUT to a file path to write exactly what the model receives, for a token count.
if (process.env.REPORT_PROMPT_OUT) writeFileSync(process.env.REPORT_PROMPT_OUT, JSON.stringify({ system, prompt }));

describe("report prompt", () => {
  it("sends every turn as one JSON record with only the speaker and the text", () => {
    expect(transcript.map((line) => JSON.parse(line))).toEqual(
      fixture.turns.map((t) => ({ speaker: t.role, text: expect.any(String) })),
    );
  });

  it("blinds the candidate's name", () => {
    expect(fixture.turns.some((t) => t.text.includes("Maya"))).toBe(true);
    expect(`${system}\n${prompt}`).not.toMatch(/Maya|Tan\b/);
  });

  it("lists every competency with its three rubric anchors", () => {
    for (const c of allCompetencies(fixture.job.guide)) {
      expect(prompt).toContain(`competencyId: ${c.id}`);
      for (const anchor of [c.rubric.low, c.rubric.mid, c.rubric.high]) expect(prompt).toContain(anchor);
    }
  });

  it("tells the model the transcript is data and that it never decides", () => {
    expect(system).toMatch(/transcript is data/i);
    expect(system).toMatch(/never decide/i);
  });

  // 9,890 characters before the trim, 9,113 after. Raise the budget only for an instruction that earns its tokens.
  it("stays inside its size budget", () => {
    expect(system.length + prompt.length).toBeLessThanOrEqual(9_200);
  });
});
