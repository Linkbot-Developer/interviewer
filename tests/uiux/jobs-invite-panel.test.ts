import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AdjustmentFields, TIME_OPTIONS, timeFactorLabel } from "@/components/jobs/adjustment-fields";
import { AdjustInvite } from "@/components/jobs/adjust-invite";
import { AiInviteRows } from "@/components/jobs/ai-invite-rows";
import { CandidateList } from "@/components/jobs/candidate-list";
import { HumanInviteForm } from "@/components/jobs/human-invite-form";
import type { Candidate } from "@/lib/db/schema";

vi.mock("@/app/dashboard/actions", () => ({ createInviteAction: vi.fn(), regenerateInviteAction: vi.fn(), reopenInterviewAction: vi.fn() }));
vi.mock("@/app/dashboard/invites/actions", () => ({ adjustInvite: vi.fn() }));

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const noop = () => undefined;
const fields = () => html(h(AdjustmentFields, { idPrefix: "t", timeFactor: 100, onTimeFactor: noop }));
/** No control or wording that would let a recruiter allow typed answers: interviews are voice and video only. */
const noTyping = (out: string) => {
  expect(out).not.toContain("allowText");
  expect(out).not.toContain('type="checkbox"');
  expect(out).not.toMatch(/typed answers/i);
};

describe("adjustment fields, as submitted to adjustInvite", () => {
  it("offers extra time only: no typed-answers option", () => {
    noTyping(fields());
  });

  it("offers the server's four time factors, labelled in plain percent", () => {
    expect(TIME_OPTIONS.map((o) => o.value)).toEqual([100, 125, 150, 200]);
    expect(timeFactorLabel(125)).toBe("25%");
    expect(timeFactorLabel(100)).toBe("None");
    expect(fields()).toContain('name="timeFactor"');
  });
});

describe("Adjust on a candidate row", () => {
  it("is closed until asked for, and its toggle is named for the person", () => {
    const out = html(h(AdjustInvite, { candidateId: "c1", name: "Ada Lovelace", timeFactor: 100 }));
    expect(out).toContain('aria-label="Adjust Ada Lovelace&#x27;s interview"');
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain('name="candidateId"');
  });

  it("summarises what is already set, in words, beside the toggle", () => {
    const out = html(h(AdjustInvite, { candidateId: "c1", name: "Ada", timeFactor: 125 }));
    expect(out).toContain("Extra time 25%");
    noTyping(out);
  });
});

describe("candidate list: no way to allow typing", () => {
  // An invite made before typed answers were retired: it may hold the old permission and a stored request to type.
  const old = {
    id: "c1", jobId: "j1", name: "Ada Lovelace", email: "ada@example.com", status: "invited", kind: "ai", tokenExpiresAt: new Date(Date.now() + 86_400_000),
    deletedAt: null, decision: null, endedReason: null, reportStatus: null, meetingProvider: null, consentAt: null, consentDeclinedAt: null, completedAt: null,
    timeFactor: 100, allowText: true, adjustmentRequestedAt: new Date(),
  } as unknown as Candidate;

  const list = () => html(h(CandidateList, { people: [old], demoIds: new Set<string>(), blindIds: new Set<string>() }));

  it("offers no typed-answers button or form, even for an invite that allowed typing", () => {
    const out = list();
    expect(out).not.toMatch(/allow typed answers/i);
    expect(out).not.toContain("Typed answers allowed");
    expect(out).toContain('aria-label="Adjust Ada Lovelace&#x27;s interview"');
  });

  it("still shows a request to type that was stored before, so the recruiter can get in touch", () => {
    expect(list()).toContain("Asked to answer by typing");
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
    expect(read("src/components/jobs/invite-batch.ts")).toMatch(/name: row\.name\.trim\(\), email: row\.email\.trim\(\), timeFactor: row\.timeFactor, kind: "ai"/);
    const human = read("src/components/jobs/human-invite-form.tsx");
    for (const key of ["kind: \"meeting\"", "meetingProvider", "meetingRef", "startsAt", "timeZone", "sendInvitation"]) expect(human).toContain(key);
    expect(read("src/components/jobs/adjust-invite.tsx")).toContain('name="candidateId"');
  });
});
