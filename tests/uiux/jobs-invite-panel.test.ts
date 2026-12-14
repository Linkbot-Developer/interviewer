import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AdjustmentFields, TIME_OPTIONS, timeFactorLabel } from "@/components/jobs/adjustment-fields";
import { AdjustInvite } from "@/components/jobs/adjust-invite";
import { AiInviteRows } from "@/components/jobs/ai-invite-rows";
import { HumanInviteForm } from "@/components/jobs/human-invite-form";

vi.mock("@/app/dashboard/actions", () => ({ createInviteAction: vi.fn() }));
vi.mock("@/app/dashboard/invites/actions", () => ({ adjustInvite: vi.fn() }));

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const count = (s: string, needle: string) => s.split(needle).length - 1;
const noop = () => undefined;
const fields = (allowText: boolean, formName = true) => html(h(AdjustmentFields, { idPrefix: "t", timeFactor: 100, allowText, onTimeFactor: noop, onAllowText: noop, formName }));

describe("adjustment fields, as submitted to adjustInvite", () => {
  it("sends allowText exactly once, as an explicit false when the box is off", () => {
    const out = fields(false);
    expect(count(out, 'name="allowText"')).toBe(1);
    expect(out).toContain('type="hidden" name="allowText" value="false"');
  });

  it("sends an explicit true when the box is on, still exactly once", () => {
    const out = fields(true);
    expect(count(out, 'name="allowText"')).toBe(1);
    expect(out).toContain('type="hidden" name="allowText" value="true"');
  });

  it("gives the checkbox itself no name, so FormData has no second allowText to disagree with the hidden one", () => {
    const checkbox = fields(true).match(/<input[^>]*type="checkbox"[^>]*>/)?.[0] ?? "";
    expect(checkbox).not.toBe("");
    expect(checkbox).not.toContain("name=");
  });

  it("sends nothing named allowText when it is not part of a form (the batch rows)", () => {
    expect(count(fields(true, false), 'name="allowText"')).toBe(0);
  });

  it("offers the server's four time factors, labelled in plain percent", () => {
    expect(TIME_OPTIONS.map((o) => o.value)).toEqual([100, 125, 150, 200]);
    expect(timeFactorLabel(125)).toBe("25%");
    expect(timeFactorLabel(100)).toBe("None");
    expect(fields(false)).toContain('name="timeFactor"');
  });
});

describe("Adjust on a candidate row", () => {
  it("is closed until asked for, and its toggle is named for the person", () => {
    const out = html(h(AdjustInvite, { candidateId: "c1", name: "Ada Lovelace", timeFactor: 100, allowText: false }));
    expect(out).toContain('aria-label="Adjust Ada Lovelace&#x27;s interview"');
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain('name="candidateId"');
  });

  it("summarises what is already set, in words, beside the toggle", () => {
    const out = html(h(AdjustInvite, { candidateId: "c1", name: "Ada", timeFactor: 125, allowText: true }));
    expect(out).toContain("Extra time 25%");
    expect(out).toContain("Typed answers allowed");
  });
});

describe("form contract of the invite forms", () => {
  it("AI rows: one blank person, one primary button, a visible reason while it is disabled", () => {
    const out = html(h(AiInviteRows, { jobId: "j1", onCreated: noop }));
    expect(out).toContain("People to invite");
    expect(out).toContain("Candidate name");
    expect(out).toContain('type="email"');
    expect(out).toContain("Create link");
    expect(out).toContain("Add another person");
    expect(out).toMatch(/aria-disabled="true"[^>]*aria-describedby="invite-why"|aria-describedby="invite-why"[^>]*aria-disabled="true"/);
    expect(out).not.toContain("Remove person");
  });

  it("AI rows: offers a calendar invitation when a calendar is connected, and says how to connect one when it is not", () => {
    const on = html(h(AiInviteRows, { jobId: "j1", onCreated: noop, calendarLabel: "Google Calendar" }));
    expect(on).toContain("Send a calendar invitation through Google Calendar");
    expect(on).not.toContain("connect a calendar in Settings");
    expect(on).not.toContain('type="datetime-local"'); // the time field appears once the box is ticked
    const off = html(h(AiInviteRows, { jobId: "j1", onCreated: noop }));
    expect(off).not.toContain("Send a calendar invitation");
    expect(off).toContain("connect a calendar in Settings");
    expect(off).toContain('href="/dashboard/settings"');
  });

  it("a staged invitation does not offer it (its create call has no time)", () => {
    const out = html(h(AiInviteRows, { jobId: "j1", onCreated: noop, calendarLabel: "Google Calendar", withAdjustments: false, create: async () => ({ ok: false as const, error: "x" }) }));
    expect(out).not.toContain("calendar invitation");
    expect(out).not.toContain("connect a calendar");
  });

  it("the invite panel passes the connected calendar to the AI rows", () => {
    expect(read("src/components/invite-panel.tsx")).toMatch(/<AiInviteRows[^>]*calendarLabel=\{calendarLabel\}/);
  });

  it("human-led form: the fields createInviteAction's meeting kind reads", () => {
    const out = html(h(HumanInviteForm, { jobId: "j1", calendarLabel: "Google Calendar", meetingProviders: [{ id: "zoom", label: "Zoom", refHint: "" }], onCreated: noop }));
    for (const name of ["name", "email", "meetingProvider", "startsAt", "meetingRef", "sendInvitation"]) expect(out).toContain(`name="${name}"`);
    expect(out).toContain("Send a calendar invitation through Google Calendar");
    expect(out).not.toContain('name="allowText"');
    expect(out).not.toContain('name="timeFactor"');
  });

  it("the sources call the existing actions with the unchanged payload keys", () => {
    const rows = read("src/components/jobs/ai-invite-rows.tsx");
    // The payload is built by aiInviteInput (its exact output is pinned in jobs-invite-batch.test.ts).
    expect(rows).toMatch(/createInviteAction\(jobId, aiInviteInput\(r, withTime, /);
    expect(read("src/components/jobs/invite-batch.ts")).toMatch(/name: row\.name\.trim\(\), email: row\.email\.trim\(\), timeFactor: row\.timeFactor, allowText: row\.allowText, kind: "ai"/);
    const human = read("src/components/jobs/human-invite-form.tsx");
    for (const key of ["kind: \"meeting\"", "meetingProvider", "meetingRef", "startsAt", "timeZone", "sendInvitation"]) expect(human).toContain(key);
    expect(read("src/components/jobs/adjust-invite.tsx")).toContain('name="candidateId"');
  });
});
