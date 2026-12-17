import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AccentPreview } from "@/components/review/accent-preview";
import { EvidenceLegend, EvidenceQuote } from "@/components/review/evidence-quote";
import { ImportSteps } from "@/components/review/import-steps";
import { ScoreRow } from "@/components/review/score-row";
import { AssessmentPanel } from "@/components/review/assessment";
import { DecisionControls } from "@/components/review/decision-panel";
import { Transcript } from "@/components/transcript";

vi.mock("@/app/dashboard/actions", () => ({ setDecision: vi.fn() }));
vi.mock("@/app/dashboard/candidates/[id]/actions", () => ({ requestAssessment: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
/** The words a person reads, without the markup. */
const text = (markup: string) => markup.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("EvidenceQuote", () => {
  it("links a verified quote to its turn, with round and time in the link's name, on the wash", () => {
    const out = html(h(EvidenceQuote, { text: "I cut the settings screen", verified: true, turnSeq: 14, round: "Round 2", time: "12:41" }));
    expect(out).toContain('href="#turn-14"');
    expect(out).toContain('aria-label="Found word for word in the transcript: Round 2, 12:41"');
    expect(out).toContain('class="wash"');
    expect(out).toContain("said");
  });
  it("says in words that an unverified quote is unverified, with no wash and no link", () => {
    const out = html(h(EvidenceQuote, { text: "We tested everything", verified: false, turnSeq: null, round: "Round 1", time: "" }));
    expect(out).toContain("Not found word for word in the transcript; treat as unverified");
    expect(out).not.toContain("wash");
    expect(out).not.toContain("href=");
  });
  it("a verified quote with no turn to link to is treated as unverified", () => {
    expect(html(h(EvidenceQuote, { text: "x", verified: true, turnSeq: null, round: "r", time: "" }))).toContain("treat as unverified");
  });
  it("the legend names the serif and the yellow in words", () => {
    const out = html(h(EvidenceLegend));
    expect(out).toContain("what the candidate said");
    expect(out).toContain(": quoted as evidence.");
  });
});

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
    // Each competency and each quote once: no second list of competencies or quotes elsewhere in the panel.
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
    expect((out.match(/name="score"/g) ?? []).length).toBe(10);
  });

  it("never generated: says so, offers the button, and the competencies can be scored already", () => {
    const words = text(render({ view: { aiVisible: true, hasReport: false, preparedAt: null }, report: { state: "none" } }));
    expect(words).toContain("Not generated yet.");
    expect(words).toContain("Show AI assessment");
    expect(words).toContain("You scored 0 of 2");
  });

  it("while it is being written: says so and keeps the button, which waits for that run instead of starting another", () => {
    const out = render({ view: { aiVisible: true, hasReport: false, preparedAt: null }, report: { state: "pending" } });
    expect(text(out)).toContain("Being prepared now.");
    expect(text(out)).toContain("Show AI assessment");
    expect((out.match(/name="score"/g) ?? []).length).toBe(10);
  });

  it("when generation failed: the reason in words and Try again, keeping the last good assessment if there is one", () => {
    const none = text(render({ view: { aiVisible: true, hasReport: false, preparedAt: null }, report: { state: "failed", reason: "The AI model could not be reached." } }));
    expect(none).toContain("The AI assessment could not be generated.");
    expect(none).toContain("The AI model could not be reached.");
    expect(none).toContain("Try again");
    expect(none).not.toContain("Not generated yet");
    const kept = text(render({ open: true, view: { aiVisible: true, overall }, report: { state: "failed", reason: "The AI model could not be reached." } }));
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
    expect((out.match(/name="score"/g) ?? []).length).toBe(10);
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

describe("DecisionControls", () => {
  const props = { candidateId: "c1", decision: null, setBy: null, setOn: "—", me: "me@x", canDecide: true } as const;
  it("preselects nothing and says No decision yet", () => {
    const out = html(h(DecisionControls, props));
    expect(out).not.toContain('aria-pressed="true"');
    expect(out).toContain("No decision yet");
    expect(out.indexOf("Shortlist")).toBeLessThan(out.indexOf("Hold"));
    expect(out.indexOf("Hold")).toBeLessThan(out.indexOf("Reject"));
  });
  it("shows the saved decision as pressed (check icon), who set it in the status line, and Clear decision", () => {
    const out = html(h(DecisionControls, { ...props, decision: "hold", setBy: "me@x", setOn: "14 Dec 2026" }));
    expect(out).toContain('aria-pressed="true"');
    expect(out).toContain("On hold. Set by you on 14 Dec 2026.");
    expect(out).toContain("Clear decision");
  });
  it("explains in words why the buttons are inactive before the interview has finished", () => {
    const out = html(h(DecisionControls, { ...props, canDecide: false }));
    expect(out).toContain("You can decide once the interview has finished.");
    expect(out).toContain('aria-describedby="decide-why"');
  });
});

describe("ImportSteps", () => {
  it("shows every step with its state in words", () => {
    const out = html(h(ImportSteps, { steps: [
      { title: "Candidate agreement", state: "done", stateLabel: "Agreed", children: "a" },
      { title: "Meeting details", state: "current", stateLabel: "To do", children: "b" },
      { title: "Get the transcript", state: "blocked", stateLabel: "Not possible yet", children: "c" },
      { title: "Scorecard", state: "todo", stateLabel: "After import", children: "d" },
    ] }));
    for (const w of ["Candidate agreement", "Agreed", "Meeting details", "To do", "Get the transcript", "Not possible yet", "Scorecard", "After import"]) expect(out).toContain(w);
    expect((out.match(/<li/g) ?? []).length).toBe(4);
  });
});

describe("AccentPreview", () => {
  it("says the colour was adjusted only when it was", () => {
    expect(html(h(AccentPreview, { accent: "#0284c7", agencyName: "Harbour" }))).toContain("Your colour was adjusted slightly so button text stays readable");
    expect(html(h(AccentPreview, { accent: "#0f5c6e", agencyName: "Harbour" }))).not.toContain("adjusted slightly");
  });
  it("copes with a half-typed colour", () => {
    expect(html(h(AccentPreview, { accent: "#0f5", agencyName: "" }))).toContain("Enter a colour like #0f5c6e");
  });
});

describe("Transcript", () => {
  const lines = [
    { seq: 1, role: "interviewer" as const, text: "Tell me about a project.", tMs: 0, round: "Experience", source: null },
    { seq: 2, role: "candidate" as const, text: "I cut the settings screen from forty fields to eight.", tMs: 5000, round: "Experience", source: "device" as const },
    { seq: 3, role: "candidate" as const, text: "We typed this one.", tMs: 9000, round: "Experience", source: "text" as const },
  ];
  const render = (extra = {}) => html(h(Transcript, { lines, candidateName: "Priya", lang: "ja-JP", evidence: [{ seq: 2, quote: "cut the settings screen" }], ...extra }));
  it("sets the candidate's words in the serif with the interview language, and the interviewer's in the sans", () => {
    const out = render();
    expect(out).toContain('lang="ja-JP"');
    expect((out.match(/class="said /g) ?? []).length).toBe(2);
  });
  it("captions only sources that are not the default, with the exact sysdesign strings, and says so once in the bar", () => {
    const out = render();
    expect(out).toContain("Transcribed on the candidate&#x27;s device, not checked by the server");
    expect(out).toContain("Typed by the candidate");
    expect(out).toContain("Some answers were transcribed on the candidate&#x27;s device and not checked by the server.");
    expect((out.match(/not checked by the server/g) ?? []).length).toBe(2);
  });
  it("keeps the turn anchors and puts the wash only on the quoted words", () => {
    const out = render();
    expect(out).toContain('id="turn-2"');
    expect(out).toContain('<span class="wash">cut the settings screen</span>');
  });
  it("counts messages", () => {
    expect(render()).toContain("3 messages");
  });
});

describe("page wiring (source)", () => {
  const page = read("src/app/dashboard/candidates/[id]/page.tsx");
  it("gets AI numbers only through the review loader and never selects the reports table", () => {
    expect(page).toContain('from "@/lib/review/view"');
    expect(page).not.toMatch(/\.from\(reports\)/);
    expect(page).not.toMatch(/\breport\??\.(band|weightedScore)\b/);
    expect(page).not.toContain("reviewerScores");
  });
  it("hides the decision, the note and the activity from a blind second rater", () => {
    expect(page).toContain("view.canSecondRate");
    expect(page).toContain("trySaveSecondRating");
    expect(page).toMatch(/!blind && \(\s*<Disclosure summary=\{<Title id="activity">/);
  });
  it("renders one assessment, and a row's AI score only from the loader's view", () => {
    expect(page).toContain("<AssessmentPanel");
    expect(page).toContain("...(v?.ai ? { ai: v.ai } : {})");
    expect(page).not.toContain("<ScoreRow");
    expect(page).not.toContain("AI-prepared summary");
  });
  it("puts the transcript first and the assessment under it, and loads the AI's assessment only when it is opened", () => {
    expect(page.indexOf('<h2 id="transcript"')).toBeGreaterThan(-1);
    expect(page.indexOf('<h2 id="transcript"')).toBeLessThan(page.indexOf("{assessment}"));
    expect(page).toContain("getReviewView(db, id, viewer, { withAi: aiOpen })");
    expect(page).toContain('const aiOpen = sp.ai === "1"');
  });
  it("keeps the report header string and writes no decision itself", () => {
    expect(page).toContain("REPORT_HEADER");
    expect(page).not.toContain("setDecision");
  });
});

describe("audit page wiring (source)", () => {
  const page = read("src/app/dashboard/audit/page.tsx");
  it("labels pseudonymised rows 'Erased candidate' (approved J), without a link, and never prints a raw code", () => {
    expect(page).toContain('label="Erased candidate"');
    expect(page).toContain("auditLabel(e.action)");
    expect(page).not.toContain("replaceAll");
  });
  it("keeps the 200-row paging", () => {
    expect(page).toContain("const PAGE = 200");
  });
});
