import { createElement as h } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AssessmentPanel } from "@/components/review/assessment";
import { ScoreRow } from "@/components/review/score-row";

vi.mock("@/app/dashboard/candidates/[id]/actions", () => ({ requestAssessment: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));

/** The words a person reads, without the markup. */
const text = (markup: string) => markup.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
const scoreFields = (markup: string) => (markup.match(/name="score"/g) ?? []).length;

describe("ScoreRow", () => {
  const base = { id: "ps", name: "Problem solving", weight: 3, roundTitle: "Experience", quotes: [], yourScore: null, action: async () => ({ ok: true }) };
  it("is a form with the field name the action reads, one radio per score, and says Not set", () => {
    const out = html(h(ScoreRow, base));
    expect(out).toContain('name="score"');
    expect((out.match(/type="radio"/g) ?? []).length).toBe(5);
    expect(text(out)).toContain("Your score for Problem solving");
    expect(out).toContain("Not set");
    expect(out).toContain("No quotes were found for this competency.");
  });
  it("shows no AI score or rationale unless the page hands it one", () => {
    const out = html(h(ScoreRow, base));
    expect(out).not.toContain("AI draft");
    expect(text(out)).not.toMatch(/\d of 5/);
  });
  it("shows the AI's score and rationale, before the reviewer's own control, when the page hands them over", () => {
    const out = html(h(ScoreRow, { ...base, ai: { score: 4, rationale: "Gives a measured example." } }));
    expect(out).toContain("AI draft");
    expect(text(out)).toContain("4 of 5");
    expect(out).toContain("Gives a measured example.");
    expect(out.indexOf("AI draft")).toBeLessThan(out.indexOf("Your score"));
  });
  it("says in words when the AI found too little evidence to score", () => {
    const out = html(h(ScoreRow, { ...base, ai: { score: null, rationale: "The candidate did not discuss budgets." } }));
    expect(out).toContain("Not enough evidence to score");
    expect(text(out)).not.toMatch(/\d of 5/);
  });
  it("for a blind second rater leaves the quotes out without claiming none were found", () => {
    const out = html(h(ScoreRow, { ...base, quotesWithheld: true }));
    expect(out).not.toContain("No quotes were found");
    expect(text(out)).toContain("Your score for Problem solving");
  });
  it("has the Clear score control once a score exists", () => {
    expect(html(h(ScoreRow, { ...base, yourScore: 4 }))).toContain("Clear score");
    expect(html(h(ScoreRow, base))).not.toContain("Clear score");
  });
});

describe("AssessmentPanel", () => {
  const action = async () => ({ ok: true });
  const quote = { text: "I reconciled 40 ledgers every month", verified: true, turnSeq: 4, round: "Experience", time: "03:10" };
  const row = (id: string, name: string, ai?: { score: number | null; rationale: string }) => ({ id, name, weight: 2, roundTitle: "Experience", quotes: [{ ...quote, text: `${quote.text} (${id})` }], yourScore: null, action, ...(ai ? { ai } : {}) });
  /** A row as the page builds it while the AI assessment is closed: no AI score, no quotes. */
  const closedRow = (id: string, name: string) => ({ id, name, weight: 2, roundTitle: "Experience", quotes: [], quotesWithheld: true, yourScore: null, action });
  const overall = { band: "solid" as const, weightedScore: 3.62, coverage: 1, summary: "Clear on reconciliation, thin on stakeholders.", strengths: ["Concrete month-end examples"], gaps: ["Little on stakeholder updates"] };
  const base = { aiVisible: false, hasReport: true, heuristic: false, unrated: ["ps", "co"], quotesWithheld: false, preparedAt: new Date("2026-12-17T10:00:00Z") };
  type Props = Parameters<typeof AssessmentPanel>[0];
  const render = (props: Omit<Partial<Props>, "view"> & { view?: Partial<Props["view"]> }) =>
    html(
      h(AssessmentPanel, {
        candidateId: "c1",
        blind: false,
        open: false,
        report: { state: "ready" },
        rows: [closedRow("ps", "Problem solving"), closedRow("co", "Communication")],
        ...props,
        view: { ...base, ...props.view },
      }),
    );
  const BANDS = ["Strong fit", "Good fit", "Possible fit", "Weak fit", "Weighted score"];
  const unavailable = { aiVisible: true, hasReport: false, preparedAt: null };
  const failed = { state: "failed", reason: "The AI model could not be reached." } as const;

  it("opened: the AI's fit, summary, strengths and concerns on top, then each competency once with its AI score beside the reviewer's control", () => {
    const out = render({
      open: true,
      view: { aiVisible: true, overall, unrated: ["co"] },
      rows: [row("ps", "Problem solving", { score: 4, rationale: "Walked through a measured fix." }), row("co", "Communication", { score: 3, rationale: "Explained it plainly." })],
    });
    const words = text(out);
    expect(words).toContain("AI assessment: Good fit");
    expect(words).toContain("Weighted score 3.62 of 5");
    expect(words).toContain("Clear on reconciliation, thin on stakeholders.");
    expect(words).toContain("Concrete month-end examples");
    expect(words).toContain("Little on stakeholder updates");
    expect(words).toContain("Walked through a measured fix.");
    expect(words).toContain("4 of 5");
    expect(words).toContain("You make the decision.");
    expect(words).toContain("You scored 1 of 2");
    expect(words).toContain("Regenerate");
    expect(words).toContain("Hide AI assessment");
    expect(out.match(/<h4[^>]*>Problem solving<\/h4>/g)).toHaveLength(1);
    expect(out.match(/I reconciled 40 ledgers every month \(ps\)/g)).toHaveLength(1);
    expect(out.indexOf("Good fit")).toBeLessThan(out.indexOf("Problem solving"));
  });

  it("closed by default: one Show AI assessment button and nothing the AI wrote, with the reviewer's score controls", () => {
    const out = render({ view: { aiVisible: true, overall } });
    const words = text(out);
    expect(words).toContain("Show AI assessment");
    expect(words).toContain("Prepared");
    for (const label of BANDS) expect(words).not.toContain(label);
    expect(words).not.toContain(overall.summary);
    expect(words).not.toContain("Regenerate");
    expect(scoreFields(out)).toBe(10);
  });

  it("never generated: says so, offers the button, and the competencies can be scored already", () => {
    const words = text(render({ view: unavailable, report: { state: "none" } }));
    expect(words).toContain("Not generated yet.");
    expect(words).toContain("Show AI assessment");
    expect(words).toContain("You scored 0 of 2");
  });

  it("while it is being written: says so and keeps the button, which waits for that run instead of starting another", () => {
    const out = render({ view: unavailable, report: { state: "pending" } });
    expect(text(out)).toContain("Being prepared now.");
    expect(text(out)).toContain("Show AI assessment");
    expect(scoreFields(out)).toBe(10);
  });

  it("when generation failed: the reason in words and Try again, keeping the last good assessment if there is one", () => {
    const none = text(render({ view: unavailable, report: failed }));
    expect(none).toContain("The AI assessment could not be generated.");
    expect(none).toContain("The AI model could not be reached.");
    expect(none).toContain("Try again");
    expect(none).not.toContain("Not generated yet");
    const kept = text(render({ open: true, view: { aiVisible: true, overall }, report: failed }));
    expect(kept).toContain("Below is the last assessment that was generated.");
    expect(kept).toContain("Good fit");
  });

  it("Rate first before every competency is scored: no button, the count of scored competencies, the controls are there", () => {
    const out = render({ view: { unrated: ["co"] } });
    const words = text(out);
    expect(words).toContain("The AI's assessment opens when you have scored every competency");
    expect(words).toContain("1 of 2 scored");
    expect(words).not.toContain("Show AI assessment");
    for (const label of BANDS) expect(words).not.toContain(label);
    expect(scoreFields(out)).toBe(10);
  });

  it("opened, names the fit for every band and says when only part of the rubric was scored", () => {
    for (const [band, label] of [["strong", "Strong fit"], ["solid", "Good fit"], ["mixed", "Possible fit"], ["limited", "Weak fit"], ["insufficient", "Not enough evidence"]] as const) {
      expect(text(render({ open: true, view: { aiVisible: true, overall: { ...overall, band } } }))).toContain(`AI assessment: ${label}`);
    }
    const partial = text(render({ open: true, view: { aiVisible: true, overall: { ...overall, coverage: 0.6 } } }));
    expect(partial).toContain("from competencies worth 60% of the rubric weight");
  });

  it("opened, demo scoring is flagged inside the assessment", () => {
    expect(text(render({ open: true, view: { aiVisible: true, overall, heuristic: true } }))).toContain("Demo scoring.");
  });

  it("a blind second rater: no AI view, no button, no quotes", () => {
    const out = render({ blind: true, open: true, view: { quotesWithheld: true }, rows: [{ ...row("ps", "Problem solving"), quotes: [], quotesWithheld: true }] });
    const words = text(out);
    expect(words).toContain("Assessment, second rating");
    expect(words).toContain("The AI's assessment stays hidden until you finish.");
    expect(words).not.toContain("AI draft");
    expect(words).not.toContain("Show AI assessment");
    expect(words).not.toContain("Regenerate");
    expect(words).not.toContain("No quotes were found");
  });
});
