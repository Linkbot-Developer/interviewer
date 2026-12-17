import { createElement as h } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { ListRow } from "@/components/ui/list-row";
import { Note } from "@/components/ui/note";
import { SaveStatus } from "@/components/ui/save-status";
import { Disclosure, Section, Sheet } from "@/components/ui/sheet";
import { StatusChip, type StatusKey } from "@/components/ui/status-chip";

describe("StatusChip", () => {
  const WORDS: Record<StatusKey, string> = {
    invited: "Not started", started: "In progress", completed: "Completed", expired: "Expired", connection_lost: "Connection lost",
    withdrawn: "Withdrawn", draft: "Draft", published: "Published", scorecard_ready: "Scorecard ready", scorecard_failed: "Scorecard failed",
    transcript_missing: "Transcript not imported", no_decision: "No decision yet", shortlist: "Shortlisted", hold: "On hold", reject: "Rejected",
    over_time: "Over time", disabled: "Disabled", deleted_candidate: "Deleted candidate", adjustment: "Extra time",
    advanced: "Advanced", missed: "Missed", cancelled: "Cancelled", scheduled: "Scheduled", link_sent: "Link made", proceed: "Advanced",
  };

  it.each(Object.entries(WORDS))("%s shows an icon and the word %j", (status, word) => {
    const out = html(h(StatusChip, { status: status as StatusKey }));
    expect(out).toContain("<svg");
    expect(out).toContain(word);
  });

  it("a rejection is neutral: a human decision, not a failure", () => {
    const out = html(h(StatusChip, { status: "reject" }));
    expect(out).not.toMatch(/ui-tone-(problem|attention|ok)/);
  });

  it("uses the tone of the meaning", () => {
    expect(html(h(StatusChip, { status: "scorecard_failed" }))).toContain("ui-tone-problem");
    expect(html(h(StatusChip, { status: "completed" }))).toContain("ui-tone-ok");
    expect(html(h(StatusChip, { status: "started" }))).toContain("ui-tone-info");
    expect(html(h(StatusChip, { status: "hold" }))).toContain("ui-tone-attention");
  });

  it("takes a label for statuses with a number", () => {
    const out = html(h(StatusChip, { status: "over_time", label: "Over by 4 min" }));
    expect(out).toContain("Over by 4 min");
    expect(out).not.toContain("Over time");
  });
});

describe("Note", () => {
  it("announces a problem and nothing else by default", () => {
    expect(html(h(Note, { tier: "problem", children: "x" }))).toContain('role="alert"');
    expect(html(h(Note, { tier: "attention", children: "x" }))).not.toContain("role=");
    expect(html(h(Note, { tier: "info", children: "x" }))).not.toContain("role=");
  });

  it("takes a role and a title, and always draws an icon", () => {
    const out = html(h(Note, { tier: "info", role: "status", title: "Heads up", children: "Body" }));
    expect(out).toContain('role="status"');
    expect(out).toContain("Heads up");
    expect(out).toContain("<svg");
  });
});

describe("Sheet, Section, Disclosure", () => {
  it("Sheet renders the element asked for and carries its density", () => {
    const out = html(h(Sheet, { as: "aside", density: "candidate", labelledBy: "t", children: "x" }));
    expect(out).toMatch(/^<aside/);
    expect(out).toContain('data-density="candidate"');
    expect(out).toContain('aria-labelledby="t"');
    expect(html(h(Sheet, { padded: false, children: "x" }))).not.toContain("ui-sheet-pad");
  });

  it("Section heading level is 2 by default and 3 on request (r1 S4)", () => {
    expect(html(h(Section, { title: "A", children: "x" }))).toContain("<h2");
    expect(html(h(Section, { title: "A", level: 3, children: "x" }))).toContain("<h3");
    expect(html(h(Section, { title: "A", level: 3, children: "x" }))).not.toContain("<h2");
  });

  it("a ListRow with actions stretches its primary link over the row (r1 S2)", () => {
    const out = html(h(ListRow, { href: "/x", primary: "Priya", actions: h("button", null, "Review Priya") }));
    expect(out).toContain("ui-row-link");
    expect(out).toContain("Review Priya");
  });

  it("Section is labelled only when it has a title and an id", () => {
    expect(html(h(Section, { title: "People", titleId: "p", children: "x" }))).toContain('aria-labelledby="p"');
    expect(html(h(Section, { title: "People", children: "x" }))).not.toContain("aria-labelledby");
  });

  it("Disclosure is a details element; defaultOpen opens it", () => {
    const out = html(h(Disclosure, { summary: "Adjustments", meta: "1 set", defaultOpen: true, children: "body" }));
    expect(out).toMatch(/^<details[^>]* open=""/);
    expect(out).toContain("Adjustments");
    expect(out).toContain("1 set");
    expect(html(h(Disclosure, { summary: "x", children: "y" }))).not.toContain("open");
  });
});

describe("ListRow", () => {
  it("with a href and no actions the whole row is the link", () => {
    const out = html(h("ul", null, h(ListRow, { href: "/dashboard/candidates/c1", ariaLabel: "Review Priya Raman", primary: "Priya Raman", secondary: "Backend engineer" })));
    expect(out).toMatch(/<li><a [^>]*href="\/dashboard\/candidates\/c1"/);
    expect(out).not.toContain("aria-label=");
    expect(out.match(/<a /g)).toHaveLength(1);
    expect(out).toContain("Backend engineer");
  });

  it("with actions only the primary text links, and the buttons stay outside the link", () => {
    const out = html(h("ul", null, h(ListRow, { href: "/x", primary: "Priya", actions: h("button", { type: "button" }, "Copy link") })));
    expect(out.match(/<a /g)).toHaveLength(1);
    expect(out).toMatch(/<a [^>]*>Priya<\/a>/);
    expect(out).toContain("<button");
  });

  it("without a href there is no link", () => {
    expect(html(h(ListRow, { primary: "Priya" }))).not.toContain("<a ");
  });

  it("stacks below the width asked for", () => {
    expect(html(h(ListRow, { primary: "x", stackBelow: 900 }))).toContain("ui-row-stack-900");
    expect(html(h(ListRow, { primary: "x" }))).toContain("ui-row-stack-760");
  });
});

describe("SaveStatus", () => {
  it("always has a live region, even when idle", () => {
    expect(html(h(SaveStatus, { state: "idle" }))).toContain('role="status"');
  });

  it("says Saved with the time", () => {
    expect(html(h(SaveStatus, { state: "saved", at: "14:32" }))).toContain("Saved 14:32");
  });

  it("shows the error with an icon and offers Retry only when it can retry", () => {
    const withRetry = html(h(SaveStatus, { state: "error", onRetry: () => {}, errorText: "Could not save the note." }));
    expect(withRetry).toContain("Could not save the note.");
    expect(withRetry).toContain("<svg");
    expect(withRetry).toContain("Retry");
    expect(html(h(SaveStatus, { state: "error" }))).not.toContain("Retry");
  });

  it("shows Saving… while saving", () => {
    expect(html(h(SaveStatus, { state: "saving" }))).toContain("Saving…");
  });
});

describe("EmptyState, Icon", () => {
  it("EmptyState shows the title, the explanation and one action", () => {
    const out = html(h(EmptyState, { title: "No interviews are waiting", action: h("a", { href: "/x" }, "Create a job") }, "When a candidate finishes, their scorecard appears here."));
    expect(out).toContain("No interviews are waiting");
    expect(out).toContain("When a candidate finishes");
    expect(out).toContain("Create a job");
  });

  it("an icon is decorative unless it has a title", () => {
    expect(html(h(Icon, { name: "check" }))).toContain('aria-hidden="true"');
    const named = html(h(Icon, { name: "mic", title: "Microphone" }));
    expect(named).toContain('role="img"');
    expect(named).toContain('aria-label="Microphone"');
    expect(named).not.toContain("aria-hidden");
  });

  it("uses a heavier stroke below 16px", () => {
    expect(html(h(Icon, { name: "check", size: 14 }))).toContain('stroke-width="2"');
    expect(html(h(Icon, { name: "check", size: 16 }))).toContain('stroke-width="1.5"');
  });
});
