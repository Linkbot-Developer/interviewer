import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CreatedLink } from "@/components/jobs/created-link";
import { InviteResult } from "@/components/jobs/invite-result";
import { orderRows, rowAction, waitingLine } from "@/components/jobs/stages/pipeline-row";
import { NotStartedCard } from "@/components/review/not-started-card";
import type { PipelineRow, PipelineStage } from "@/lib/stages/types";

vi.mock("@/app/dashboard/actions", () => ({ regenerateInviteAction: vi.fn() }));

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

const NOW = Date.UTC(2026, 11, 20, 9);
const stage = (n: number, state: PipelineStage["state"], extra: Partial<PipelineStage> = {}): PipelineStage => ({ n, title: `S${n}`, kind: "ai", state, linkState: "sent", candidateId: `c${n}`, ...extra });
const row = (extra: Partial<PipelineRow> = {}): PipelineRow => ({
  applicationId: "a1",
  name: "Priya Nair",
  email: "p@example.com",
  status: "active",
  stages: [stage(1, "open"), stage(2, "planned"), stage(3, "planned")],
  waitingOn: "candidate",
  waitingSince: Date.UTC(2026, 11, 8, 9),
  nextAction: null,
  ...extra,
});

describe("a link that was made but not opened", () => {
  it("is called not started, with the day the link was made, and never claims it was sent", () => {
    const line = waitingLine(row(), NOW, "UTC")!;
    expect(line.text).toBe("Not started yet · link made 8 Dec");
    expect(line.text).not.toMatch(/sent/i);
  });

  it("says in progress once the candidate has started", () => {
    expect(waitingLine(row({ stages: [stage(1, "started"), stage(2, "planned"), stage(3, "planned")] }), NOW, "UTC")!.text).toBe("Interview in progress");
  });

  it("offers a new link on the row, so a lost link is never a dead end, but not as the primary action", () => {
    expect(rowAction(row())).toMatchObject({ kind: "regenerate", label: "Get new link", primary: false, candidateId: "c1" });
  });

  it("offers it only while the stage is waiting to be opened", () => {
    expect(rowAction(row({ stages: [stage(1, "started"), stage(2, "planned"), stage(3, "planned")] }))).toBeNull();
    expect(rowAction(row({ waitingOn: "recruiter", stages: [stage(1, "completed"), stage(2, "planned")], nextAction: "review" }))).toMatchObject({ label: "Review" });
  });
});

describe("the order of the candidate list", () => {
  it("puts people waiting on you first, then the newest invite, so a new person is never hidden behind Show more", () => {
    const named = (name: string, extra: Partial<PipelineRow> = {}) => row({ name, applicationId: name, ...extra });
    const oldestFirst = [named("old"), named("needs-you", { waitingOn: "recruiter", nextAction: "review" }), named("mid"), named("newest")];
    expect(orderRows(oldestFirst).map((r) => r.name)).toEqual(["needs-you", "newest", "mid", "old"]);
  });
});

describe("a link just made", () => {
  const item = { name: "Dewi Lestari", link: "https://app.example.com/i/abc", expiresAt: 0 };

  const other = { name: "Budi Santoso", link: "https://app.example.com/i/def", expiresAt: 0 };
  const result = (props: Partial<Parameters<typeof InviteResult>[0]> = {}) =>
    html(h(InviteResult, { created: [item, other], batch: { done: 2, total: 2 }, uncopied: 2, closeWarning: false, onCopied: () => {}, onMore: () => {}, onDone: () => {}, ...props }));
  const count = (out: string, s: string) => out.split(s).length - 1;

  it("says once, for everyone, that the app does not email the links", () => {
    const out = result();
    expect(out).toContain("2 links ready");
    expect(count(out, "does not email candidates")).toBe(1);
  });

  it("gives each person their own link and Copy button, named for them", () => {
    const out = result();
    expect(out).toContain('aria-label="Interview link for Dewi Lestari"');
    expect(out).toContain('aria-label="Interview link for Budi Santoso"');
    expect(count(out, "link for Dewi Lestari</span>")).toBe(1);
    expect(count(out, "link for Budi Santoso</span>")).toBe(1);
  });

  it("ends with Invite more and Done, and Done is the one primary button", () => {
    const out = result();
    expect(out).toMatch(/Invite more[\s\S]*Done/);
    expect(count(out, "ui-btn-primary")).toBe(1);
    expect(out).toMatch(/ui-btn-primary[^>]*>[\s\S]*?Done/);
  });

  it("says the calendar invitation carries the links when every one was sent", () => {
    const sent = { ok: true, message: "Calendar invitation sent." };
    const out = result({ created: [{ ...item, calendar: sent }, { ...other, calendar: sent }] });
    expect(out).toContain("Each calendar invitation carries the person");
    expect(out).not.toContain("does not email candidates");
  });

  it("says how many links failed, so nobody is left out silently", () => {
    expect(result({ created: [item], batch: { done: 1, total: 3 } })).toContain("2 links could not be created");
    expect(result()).not.toContain("could not be created");
  });

  it("warns about links not copied after a close was tried", () => {
    expect(result({ closeWarning: true, uncopied: 1 })).toContain("You have not copied a link yet");
    expect(result({ closeWarning: true, uncopied: 0 })).not.toContain("You have not copied");
  });

  it("shows a calendar failure for the person it belongs to", () => {
    const out = html(h(CreatedLink, { item: { ...item, calendar: { ok: false, message: "The calendar invitation could not be sent." } }, id: "l1" }));
    expect(out).toContain("The calendar invitation could not be sent.");
    expect(out).not.toContain("does not email candidates");
  });

  it("asks once before the dialog closes with a link not copied, and Done goes through the same check", () => {
    const dialog = read("src/components/jobs/invite-dialog.tsx");
    expect(dialog).toContain("onClose={requestClose}");
    expect(dialog).toContain("onDone={requestClose}");
    expect(dialog).toMatch(/if \(uncopied > acknowledged\.current && !warn\) \{\s*setWarn\(true\);\s*return;/);
  });
});

describe("the candidate page before there is anything to review", () => {
  const card = (props: Partial<Parameters<typeof NotStartedCard>[0]> = {}) =>
    html(h(NotStartedCard, { state: "invited", meeting: false, madeAt: new Date("2026-12-15T00:00:00Z"), expiresAt: new Date("2026-12-22T00:00:00Z"), candidateId: "c1", ...props }));

  it("says the interview has not started, asks for no decision, and offers a new link", () => {
    const out = card();
    expect(out).toContain("Interview not started yet");
    expect(out).toContain("does not email candidates");
    expect(out).toContain("Get new link");
    expect(out).not.toMatch(/Advance|Hold|Reject|Transcript|Scorecard ready/);
  });

  it("explains an expired link, and an opened but empty interview, in their own words", () => {
    expect(card({ state: "expired" })).toContain("The link expired");
    const started = card({ state: "started" });
    expect(started).toContain("Interview just opened");
    expect(started).not.toContain("Get new link");
  });

  it("says a human-led interview needs its transcript first", () => {
    expect(card({ meeting: true })).toContain("transcript has not been imported yet");
  });

  it("hides the transcript, notes, decision controls and the skip link while nothing has happened", () => {
    const page = read("src/app/dashboard/candidates/[id]/page.tsx");
    expect(page).toContain("const nothingYet = !completed && history.length === 0;");
    expect(page).toContain("<NotStartedCard");
    expect(page).toMatch(/\{nothingYet \? null : blind \? \(\s*<Sheet labelledBy="transcript">/);
    expect(page).toMatch(/\{!blind && !nothingYet && \(\s*<Disclosure summary=\{<Title id="note-title">/);
    expect(page).toMatch(/\{nothingYet \? null : !blind && here \? \(\s*<StageDecisionBar/);
    expect(page).toMatch(/\{!blind && !nothingYet && \(\s*<a href="#decision"/);
    expect(page).toContain("{!meeting && !nothingYet && <IntegritySignals");
  });
});

describe("wording that promised an email", () => {
  it("no longer says a link was sent or that the recruiter should 'send link'", () => {
    for (const f of ["src/components/jobs/stages/pipeline-row.ts", "src/components/jobs/stages/stage-dialogs.tsx", "src/components/review/next-link-sheet.tsx"]) {
      const src = read(f);
      expect(src, f).not.toMatch(/link sent|Send link|Send the next interview link|Nothing is sent until you send it/);
    }
  });
});
