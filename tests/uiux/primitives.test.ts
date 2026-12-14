import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Button, LinkButton } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { ListRow } from "@/components/ui/list-row";
import { Note } from "@/components/ui/note";
import { SaveStatus } from "@/components/ui/save-status";
import { Segmented } from "@/components/ui/segmented";
import { Disclosure, Section, Sheet } from "@/components/ui/sheet";
import { StatusChip, type StatusKey } from "@/components/ui/status-chip";

const html = (el: ReactElement) => renderToStaticMarkup(el);

describe("Button", () => {
  it("renders a disabled button as aria-disabled, not native disabled, so it stays in the tab order", () => {
    const out = html(h(Button, { disabled: true, describedBy: "why" }, "Create link"));
    expect(out).toContain('aria-disabled="true"');
    expect(out).toContain('aria-describedby="why"');
    expect(out).not.toMatch(/\sdisabled(=|>|\s)/);
    expect(out).not.toContain("tabindex");
  });

  it("loading is aria-busy and aria-disabled, and keeps the label", () => {
    const out = html(h(Button, { loading: true }, "Saving…"));
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain('aria-disabled="true"');
    expect(out).toContain("Saving…");
  });

  it("an enabled button has neither attribute", () => {
    const out = html(h(Button, null, "Save"));
    expect(out).not.toContain("aria-disabled");
    expect(out).not.toContain("aria-busy");
  });

  it("merges describedBy with an aria-describedby passed in", () => {
    expect(html(h(Button, { describedBy: "a", "aria-describedby": "b" }, "x"))).toContain('aria-describedby="a b"');
  });

  it("maps variant and size to classes", () => {
    expect(html(h(Button, { variant: "primary", size: "sm" }, "x"))).toMatch(/class="ui-btn ui-btn-primary ui-btn-sm"/);
    expect(html(h(Button, { variant: "danger" }, "x"))).toContain("ui-btn-danger");
    expect(html(h(Button, null, "x"))).toMatch(/class="ui-btn"/);
  });

  it("draws the leading icon decoratively", () => {
    const out = html(h(Button, { icon: "send" }, "Send"));
    expect(out).toContain("<svg");
    expect(out).toContain('aria-hidden="true"');
  });

  // Button has no hooks, so calling it returns the <button> element and its click guard can be exercised.
  const click = (props: Record<string, unknown>) => {
    const el = Button(props as never) as ReactElement<{ onClick: (e: unknown) => void }>;
    const e = { preventDefault: vi.fn() };
    el.props.onClick(e);
    return e;
  };

  it("ignores a click while disabled and cancels the default (form submission)", () => {
    const onClick = vi.fn();
    const e = click({ disabled: true, onClick });
    expect(onClick).not.toHaveBeenCalled();
    expect(e.preventDefault).toHaveBeenCalled();
  });

  it("ignores a click while loading", () => {
    const onClick = vi.fn();
    click({ loading: true, onClick });
    expect(onClick).not.toHaveBeenCalled();
  });

  it("passes a click through when enabled, without cancelling it", () => {
    const onClick = vi.fn();
    const e = click({ onClick });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(e.preventDefault).not.toHaveBeenCalled();
  });
});

describe("LinkButton", () => {
  it("renders an anchor with the button classes", () => {
    const out = html(h(LinkButton, { href: "/dashboard", variant: "primary" }, "Open"));
    expect(out).toContain('href="/dashboard"');
    expect(out).toContain("ui-btn-primary");
  });

  it("a disabled link has no destination but stays reachable", () => {
    const out = html(h(LinkButton, { href: "/x", disabled: true, describedBy: "why" }, "Open"));
    expect(out).not.toContain("href=");
    expect(out).toContain('role="link"');
    expect(out).toContain('tabindex="0"');
    expect(out).toContain('aria-disabled="true"');
    expect(out).toContain('aria-describedby="why"');
  });
});

describe("Field", () => {
  it("ties label, help and error to the control", () => {
    const out = html(h(Field, { id: "email", name: "email", label: "Email", help: "Your work address", error: "Enter a valid email address." }));
    expect(out).toContain('<label for="email"');
    expect(out).toContain('id="email"');
    expect(out).toContain('aria-describedby="email-help email-error"');
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('id="email-help"');
    expect(out).toMatch(/id="email-error"[^>]*role="alert"|role="alert"[^>]*id="email-error"/);
    expect(out).toContain("Enter a valid email address.");
  });

  it("has no aria-invalid or describedby when there is nothing to describe", () => {
    const out = html(h(Field, { id: "n", name: "n", label: "Name" }));
    expect(out).not.toContain("aria-invalid");
    expect(out).not.toContain("aria-describedby");
  });

  it('marks a required field with the word "(required)" and the native attribute', () => {
    const out = html(h(Field, { id: "n", name: "n", label: "Name", required: true }));
    expect(out).toContain("(required)");
    expect(out).toMatch(/\srequired=""/);
  });

  it("keeps the name attribute (form contract) and any extra attribute", () => {
    const out = html(h(Field, { id: "pw", name: "password", type: "password", label: "Password", autoComplete: "current-password" }));
    expect(out).toContain('name="password"');
    expect(out).toContain('type="password"');
    expect(out).toMatch(/autocomplete="current-password"/i); // HTML attribute names are case-insensitive
  });

  it("renders a textarea and a select", () => {
    expect(html(h(Field, { as: "textarea", id: "note", name: "note", label: "Note", rows: 4 }))).toContain("<textarea");
    const sel = html(h(Field, { as: "select", id: "role", name: "role", label: "Role" }, h("option", { value: "admin" }, "Administrator")));
    expect(sel).toContain("<select");
    expect(sel).toContain("Administrator");
  });
});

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
    // Wave 6: the whole-row link has no aria-label. axe "label-content-name-mismatch" (WCAG 2.5.3) flagged a name that began
    // with "Review" while the visible text begins with the person's name; the row text now names the link.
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

describe("Segmented (first render)", () => {
  const options = [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: n }));

  it("is a radiogroup of native radios sharing one name, with the value checked", () => {
    const out = html(h(Segmented, { name: "score", legend: "Your score", options, value: "3" }));
    expect(out).toContain('role="radiogroup"');
    expect(out).toContain("<legend");
    expect(out.match(/type="radio"/g)).toHaveLength(5);
    expect(out.match(/name="score"/g)).toHaveLength(5);
    expect(out.match(/checked=""/g)).toHaveLength(1);
    expect(out).toMatch(/value="3"[^>]*checked=""|checked=""[^>]*value="3"/);
  });

  it("shows Clear only when a value exists and a label was given", () => {
    expect(html(h(Segmented, { name: "s", legend: "x", options, value: "2", clearLabel: "Clear score" }))).toContain("Clear score");
    expect(html(h(Segmented, { name: "s", legend: "x", options, value: null, clearLabel: "Clear score" }))).not.toContain("Clear score");
    expect(html(h(Segmented, { name: "s", legend: "x", options, value: "2" }))).not.toContain("Clear");
  });

  it("cards carry the descriptions and a visible Selected word that is hidden from screen readers", () => {
    const out = html(h(Segmented, { name: "kind", legend: "Interview type", variant: "cards", value: "ai", options: [{ value: "ai", label: "AI interview", description: "Anna asks the questions" }, { value: "human", label: "Meeting with a person" }] }));
    expect(out).toContain("Anna asks the questions");
    expect(out).toContain("Selected");
    expect(out).toMatch(/aria-hidden="true"[^>]*>(<svg[^]*?<\/svg>)?Selected/);
  });

  it("disables every radio and hides Clear when disabled", () => {
    const out = html(h(Segmented, { name: "s", legend: "x", options, value: "2", disabled: true, clearLabel: "Clear score" }));
    expect(out).toMatch(/<fieldset[^>]*disabled/);
    expect(out).not.toContain("Clear score");
  });
});

describe("ConfirmAction (first render)", () => {
  it("shows only the trigger, plus an empty live region", () => {
    const out = html(h(ConfirmAction, { label: "Delete candidate", confirmLabel: "Delete everything", question: "Delete everything?", consequence: "The decision stays." }));
    expect(out).toContain("Delete candidate");
    expect(out).not.toContain("Delete everything");
    expect(out).not.toContain("The decision stays.");
    expect(out).toContain('role="status"');
    expect(out).not.toContain('role="group"');
  });
});
