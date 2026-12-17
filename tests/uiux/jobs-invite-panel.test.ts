import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AdjustmentFields, TIME_OPTIONS, timeFactorLabel } from "@/components/jobs/adjustment-fields";
import { AiInviteRows } from "@/components/jobs/ai-invite-rows";
import { CandidateList } from "@/components/jobs/candidate-list";
import { HumanInviteForm } from "@/components/jobs/human-invite-form";
import type { Candidate } from "@/lib/db/schema";

vi.mock("@/app/dashboard/actions", () => ({ createInviteAction: vi.fn(), regenerateInviteAction: vi.fn(), reopenInterviewAction: vi.fn() }));
vi.mock("@/app/dashboard/invites/actions", () => ({ adjustInvite: vi.fn(), updateInvitee: vi.fn(), withdrawInvite: vi.fn() }));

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

describe("candidate list: no way to allow typing", () => {
  // An invite made before typed answers were retired: it may hold the old permission and a stored request to type.
  const old = {
    id: "c1", jobId: "j1", name: "Ada Lovelace", email: "ada@example.com", status: "invited", kind: "ai", tokenExpiresAt: new Date(Date.now() + 86_400_000),
    deletedAt: null, decision: null, endedReason: null, reportStatus: null, meetingProvider: null, consentAt: null, consentDeclinedAt: null, completedAt: null,
    timeFactor: 100, allowText: true, adjustmentRequestedAt: new Date(), timing: "anytime", scheduledAt: null, pickWindows: null,
  } as unknown as Candidate;

  const list = () => html(h(CandidateList, { people: [old], demoIds: new Set<string>(), blindIds: new Set<string>() }));

  it("offers no typed-answers button or form, even for an invite that allowed typing", () => {
    const out = list();
    expect(out).not.toMatch(/allow typed answers/i);
    expect(out).not.toContain("Typed answers allowed");
    expect(out).toContain('aria-label="Edit Ada Lovelace&#x27;s invite"');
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

  it("AI rows: each person gets a timing choice, any time by default, with no provider and no email", () => {
    const out = html(h(AiInviteRows, { jobId: "j1", onCreated: noop }));
    expect(out).toContain("When person 1 interviews");
    expect(out).toMatch(/checked="" value="anytime"/);
    expect(out).toContain("At a set time");
    expect(out).toContain("The candidate picks a time");
    expect(out).toContain("Link works until");
    expect(out).not.toMatch(/Lark|Send a calendar invitation|connect a calendar/);
    expect(out).not.toContain('type="datetime-local"'); // a time field appears only for a set time or windows
  });

  it("a staged invitation does not offer it (its stages have their own schedule)", () => {
    const out = html(h(AiInviteRows, { jobId: "j1", onCreated: noop, withAdjustments: false, create: async () => ({ ok: false as const, error: "x" }) }));
    expect(out).not.toContain("interviews</span>");
    expect(out).not.toContain("Link works until");
  });

  it("the invite panel passes the connected calendar to the meeting form only, never to the AI rows", () => {
    const panel = read("src/components/invite-panel.tsx");
    expect(panel).toMatch(/<HumanInviteForm[^>]*calendarLabel=\{calendarLabel\} calendarPerson=\{calendarPerson\}/);
    expect(panel).not.toMatch(/<AiInviteRows[^>]*calendar/);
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
    expect(rows).toMatch(/createInviteAction\(jobId, aiInviteInput\(r, withTiming\)\)/);
    expect(read("src/components/jobs/invite-batch.ts")).toMatch(/name: row\.name\.trim\(\), email: row\.email\.trim\(\), timeFactor: row\.timeFactor, kind: "ai"/);
    const human = read("src/components/jobs/human-invite-form.tsx");
    for (const key of ["kind: \"meeting\"", "meetingProvider", "meetingRef", "startsAt", "timeZone", "sendInvitation"]) expect(human).toContain(key);
    expect(read("src/components/jobs/edit-invite.tsx")).toContain('name="candidateId"');
  });
});
