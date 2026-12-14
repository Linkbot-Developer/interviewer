import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AccentPreview } from "@/components/review/accent-preview";
import { EvidenceLegend, EvidenceQuote } from "@/components/review/evidence-quote";
import { ImportSteps } from "@/components/review/import-steps";
import { ScoreRow } from "@/components/review/score-row";
import { DecisionControls } from "@/components/review/decision-panel";
import { Transcript } from "@/components/transcript";

vi.mock("@/app/dashboard/actions", () => ({ setDecision: vi.fn() }));

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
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
    expect(out).toContain("Serif text");
    expect(out).toContain("is what the candidate said or typed, as the transcript has it.");
    expect(out).toContain("marks words the AI quoted as evidence.");
  });
});

describe("ScoreRow", () => {
  const base = { id: "ps", name: "Problem solving", weight: 3, roundTitle: "Experience", quotes: [], yourScore: null, action: async () => ({ ok: true }) };
  it("is a form with the field name the action reads, one radio per score, and says Not set", () => {
    const out = html(h(ScoreRow, base));
    expect(out).toContain('name="score"');
    expect((out.match(/type="radio"/g) ?? []).length).toBe(5);
    expect(out).toContain("Your score for Problem solving");
    expect(out).toContain("Not set");
    expect(out).toContain("No quotes were found for this competency.");
  });
  it("never shows the AI figure or rationale by default, even when handed one", () => {
    const out = html(h(ScoreRow, { ...base, aiFigure: 4 }));
    expect(out).not.toContain("AI draft");
    expect(out).not.toContain("of 5<");
  });
  it("shows the AI figure after the control only when the page allows it", () => {
    const out = html(h(ScoreRow, { ...base, aiFigure: 4, aiScore: "always", rationale: "Gives a measured example." }));
    expect(out).toContain("AI draft");
    expect(out).toContain("Gives a measured example.");
    expect(out.indexOf("Your score for")).toBeLessThan(out.lastIndexOf("AI draft"));
  });
  it("afterRating waits for the reviewer's own score", () => {
    expect(html(h(ScoreRow, { ...base, aiFigure: 4, aiScore: "afterRating" }))).not.toContain("AI draft");
    expect(html(h(ScoreRow, { ...base, aiFigure: 4, aiScore: "afterRating", yourScore: 3 }))).toContain("AI draft");
  });
  it("for a blind second rater leaves the quotes out without claiming none were found", () => {
    const out = html(h(ScoreRow, { ...base, quotesWithheld: true }));
    expect(out).not.toContain("No quotes were found");
    expect(out).toContain("Your score for Problem solving");
  });
  it("has the Clear score control once a score exists", () => {
    expect(html(h(ScoreRow, { ...base, yourScore: 4 }))).toContain("Clear score");
    expect(html(h(ScoreRow, base))).not.toContain("Clear score");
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
  it("renders AI figures only when the loader says they are visible", () => {
    expect(page).toContain("view.aiVisible");
    expect(page).toContain('aiScore={view.aiVisible ? "always" : "hidden"}');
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
