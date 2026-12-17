import { createElement as h } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActionBar } from "@/components/ui/action-bar";
import { DialogSheet } from "@/components/ui/dialog-sheet";
import { IconButton } from "@/components/ui/icon-button";
import { PageHeader } from "@/components/ui/page-header";
import { PageShell } from "@/components/ui/page-shell";
import { readSource } from "./read-source";

const css = readSource("src/app/globals.css");

describe("PageShell", () => {
  it.each(["fill", "narrow", "reading", "wide"] as const)("renders the %s container", (w) => {
    expect(html(h(PageShell, { width: w, children: "x" }))).toContain(`ui-shell ui-shell-${w}`);
  });
  it("defaults to fill (the full window) and can be the main element", () => {
    expect(html(h(PageShell, { children: "x" }))).toContain("ui-shell-fill");
    expect(html(h(PageShell, { as: "main", children: "x" }))).toMatch(/^<main /);
  });
});

describe("full width (wave 6): the recruiter shell has no maximum width", () => {
  const layout = readSource("src/app/dashboard/layout.tsx");
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
  };

  it("the dashboard layout caps nothing: header, setup notes and main share one fluid gutter and the .ui-app scope", () => {
    expect(layout).not.toMatch(/max-w-(?!\[120px\])/);
    expect(layout).not.toMatch(/\bmx-auto\b/);
    expect(layout.match(/ui-gutter/g)?.length).toBe(3);
    expect(layout).toContain('className="ui-app min-h-dvh"');
  });

  it("inside .ui-app no shell width has a max-width and none is centred", () => {
    expect(rule(".ui-app .ui-shell")).toMatch(/margin-inline:\s*0/);
    expect(rule(".ui-app .ui-shell-reading,\n  .ui-app .ui-shell-wide,\n  .ui-app .ui-shell-fill")).toMatch(/max-width:\s*none/);
  });

  it("the gutter steps 1.5, 2 and 3 rem at 40rem and 64rem; the sticky action bar has no cap either", () => {
    expect(css).toMatch(/\.ui-gutter\s*\{\s*--gutter:\s*var\(--space-5\);\s*padding-inline:\s*var\(--gutter\);/);
    expect(css).toMatch(/@media \(min-width: 40rem\)\s*\{\s*\.ui-gutter\s*\{\s*--gutter:\s*var\(--space-6\)/);
    expect(css).toMatch(/@media \(min-width: 64rem\)\s*\{\s*\.ui-gutter\s*\{\s*--gutter:\s*var\(--space-7\)/);
    expect(rule(".ui-actionbar-inner")).not.toMatch(/max-width/);
  });

  it("in the app the action bar runs under the gutters to both window edges, with its content on the page columns", () => {
    expect(rule(".ui-app .ui-actionbar")).toMatch(/margin-inline:\s*calc\(-1 \* var\(--gutter\)\)/);
    expect(rule(".ui-app .ui-actionbar-inner")).toMatch(/padding-inline:\s*var\(--gutter\)/);
    expect(layout).toContain("has-[.ui-actionbar]:pb-0");
  });

  it("the width helpers exist: prose and form measures, fill, cards, split, main-aside, sticky", () => {
    expect(rule(".ui-measure-prose")).toContain("max-width: var(--measure-reading)");
    expect(rule(".ui-measure-form")).toContain("max-width: var(--measure-narrow)");
    expect(rule(".ui-fill")).toMatch(/width:\s*100%/);
    expect(rule(".ui-tiles")).toContain("repeat(auto-fill, minmax(min(100%, 20rem), 1fr))");
    expect(css).toMatch(/@media \(min-width: 64rem\)\s*\{\s*\.ui-split\s*\{[^}]*3fr[^}]*2fr/);
    expect(css).toMatch(/@media \(min-width: 80rem\)\s*\{\s*\.ui-main-aside\s*\{[^}]*var\(--split-aside\)/);
    expect(css).toMatch(/@media \(min-width: 80rem\)\s*\{\s*\.ui-main-aside-media\s*\{[^}]*6fr[^}]*24rem, 5fr/);
    expect(css).toMatch(/@media \(min-width: 80rem\)\s*\{\s*\.ui-sticky\s*\{[^}]*position:\s*sticky/);
  });

  it("the candidate side keeps its centred 40 rem column (outside .ui-app)", () => {
    expect(rule(".ui-shell-narrow")).toContain("max-width: calc(var(--measure-narrow)");
    expect(rule(".ui-shell")).toMatch(/margin-inline:\s*auto/);
  });
});

describe("PageHeader", () => {
  it("is an h1 in title2, with an optional back link that names the place, a subtitle and one action", () => {
    const out = html(
      h(PageHeader, { title: "Users", back: { href: "/dashboard/settings", label: "Settings" }, subtitle: "Who can sign in.", action: h("button", null, "Add person") }),
    );
    expect(out).toMatch(/<h1 class="text-title2[^"]*">Users<\/h1>/);
    expect(out).toContain('href="/dashboard/settings"');
    expect(out).toContain("Back to Settings");
    expect(out).toContain("Who can sign in.");
    expect(out).toContain("Add person");
  });
  it("is just the title when nothing else is given", () => {
    const out = html(h(PageHeader, { title: "Dashboard" }));
    expect(out).toContain("Dashboard");
    expect(out).not.toContain("Back to");
    expect(out).not.toContain("<p");
  });
});

describe("IconButton", () => {
  it("has an accessible name from `label`, is a type=button, and is 44px round by class", () => {
    const out = html(h(IconButton, { icon: "x", label: "Close" }));
    expect(out).toContain('aria-label="Close"');
    expect(out).toContain('type="button"');
    expect(out).toContain("ui-icon-btn");
  });
  it("is aria-disabled, not natively disabled, when disabled", () => {
    const out = html(h(IconButton, { icon: "x", label: "Close", disabled: true }));
    expect(out).toContain('aria-disabled="true"');
    expect(out).not.toMatch(/\sdisabled=""/);
  });
  it("does not run onClick while disabled", () => {
    let calls = 0;
    const el = IconButton({ icon: "x", label: "Close", disabled: true, onClick: () => void calls++ }) as { props: { onClick: (e: { preventDefault(): void }) => void } };
    el.props.onClick({ preventDefault() {} });
    expect(calls).toBe(0);
  });
});

describe("DialogSheet (markup contract; focus and Esc run in the browser)", () => {
  const out = html(h(DialogSheet, { open: false, onClose: () => {}, title: "Invite", description: "Pick people.", footer: h("button", null, "Send"), children: "body" }));
  it("is a native dialog named by its h2 and described", () => {
    expect(out).toMatch(/^<dialog /);
    expect(out).toMatch(/aria-labelledby="([^"]+)"/);
    const id = /aria-labelledby="([^"]+)"/.exec(out)![1];
    expect(out).toContain(`<h2 id="${id}"`);
    expect(out).toMatch(/aria-describedby="/);
  });
  it("has a Close button, the body and the footer", () => {
    expect(out).toContain('aria-label="Close"');
    expect(out).toContain("body");
    expect(out).toContain("Send");
  });
  it("is centred on wide screens: .ui-dialog restores margin:auto that the Tailwind preflight removes", () => {
    const block = /\.ui-dialog \{([^}]*)\}/.exec(css)![1];
    expect(block).toMatch(/(^|;|\s)margin:\s*auto\s*;/);
  });
});

describe("ActionBar", () => {
  it("is a labelled region with the status text and the action", () => {
    const out = html(h(ActionBar, { action: h("button", null, "Save"), children: "Saved 14:32" }));
    expect(out).toContain('role="region"');
    expect(out).toContain('aria-label="Actions"');
    expect(out).toContain("Saved 14:32");
    expect(out).toContain("Save");
    expect(out).toContain("ui-actionbar");
  });
});
