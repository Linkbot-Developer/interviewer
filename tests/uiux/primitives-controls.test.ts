import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Button, LinkButton } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Field } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";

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

  /** Calls Button's onClick with a fake event and returns that event. */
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
    expect(out).toMatch(/autocomplete="current-password"/i);
  });

  it("renders a textarea and a select", () => {
    expect(html(h(Field, { as: "textarea", id: "note", name: "note", label: "Note", rows: 4 }))).toContain("<textarea");
    const sel = html(h(Field, { as: "select", id: "role", name: "role", label: "Role" }, h("option", { value: "admin" }, "Administrator")));
    expect(sel).toContain("<select");
    expect(sel).toContain("Administrator");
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
