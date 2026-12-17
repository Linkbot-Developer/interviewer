import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CandidateList } from "@/components/jobs/candidate-list";
import { toCandidateRow, type CandidateRowView } from "@/components/jobs/candidate-rows";
import { nextSort, sortRows } from "@/components/jobs/candidate-table";
import type { Candidate } from "@/lib/db/schema";

vi.mock("@/app/dashboard/actions", () => ({ regenerateInviteAction: vi.fn(), reopenInterviewAction: vi.fn() }));
vi.mock("@/app/dashboard/invites/actions", () => ({ adjustInvite: vi.fn(), updateInvitee: vi.fn(), withdrawInvite: vi.fn() }));
vi.mock("@/app/dashboard/timing-actions", () => ({ updateInviteTimingAction: vi.fn() }));

const DAY = 86_400_000;
const NOW = Date.now();
const person = (extra: Partial<Candidate>): Candidate =>
  ({
    id: "c1", jobId: "j1", name: "Ada Lovelace", email: "ada@example.com", tokenHash: "secret-token-hash", sessionHash: "secret-session-hash", status: "invited", kind: "ai",
    tokenExpiresAt: new Date(NOW + 3 * DAY), tokenConsumedAt: null, startedAt: null, lastSeenAt: null, completedAt: null, endedReason: null, decision: null, decisionAt: null,
    deletedAt: null, cancelledAt: null, createdAt: new Date(NOW - DAY), reportStatus: "none", meetingProvider: null, consentAt: null, consentDeclinedAt: null,
    timeFactor: 100, adjustmentRequestedAt: null, applicationId: null, timing: "anytime", scheduledAt: null, pickWindows: null, ...extra,
  }) as Candidate;
const row = (c: Candidate, o: { blind?: boolean } = {}) => toCandidateRow(c, { demo: false, blind: o.blind ?? false, primary: false });
const html = (people: Candidate[], blindIds = new Set<string>()) => renderToStaticMarkup(h(CandidateList, { people, demoIds: new Set<string>(), blindIds }));

describe("a candidate row as the browser receives it", () => {
  it("carries no token or session hash", () => {
    const json = JSON.stringify(row(person({})));
    expect(json).not.toContain("secret-token-hash");
    expect(json).not.toContain("secret-session-hash");
  });

  it("offers Edit only while nobody has used the link, and extra time only for an AI interview", () => {
    expect(row(person({})).edit).toEqual({ canAdjust: true });
    expect(row(person({ kind: "meeting" })).edit).toEqual({ canAdjust: false });
    expect(row(person({ status: "started", startedAt: new Date() })).edit).toBeNull();
    expect(row(person({ cancelledAt: new Date() })).edit).toBeNull();
  });

  it("sends the timing as plain values only while it can change: an unused AI invite outside a staged job", () => {
    const at = NOW + DAY;
    expect(row(person({ timing: "fixed", scheduledAt: new Date(at) })).timing).toEqual({ timing: "fixed", scheduledAt: at, pickWindows: null, tokenExpiresAt: NOW + 3 * DAY });
    expect(row(person({ kind: "meeting" })).timing).toBeNull();
    expect(row(person({ status: "started", startedAt: new Date() })).timing).toBeNull();
    expect(row(person({ applicationId: "app1" })).timing).toBeNull();
    expect(row(person({ cancelledAt: new Date() })).timing).toBeNull();
    expect(row(person({ tokenExpiresAt: new Date(NOW - DAY) })).timing).toBeNull();
  });

  it("hides the decision from a blind second rater", () => {
    const done = person({ status: "completed", completedAt: new Date(), decision: "shortlist" });
    expect(row(done).decision).toBe("shortlist");
    expect(row(done, { blind: true }).decision).toBeNull();
    expect(row(done, { blind: true }).view?.label).toBe("Review");
  });

  it("shows nothing of a deleted candidate and gives no way to open them", () => {
    const r = row(person({ deletedAt: new Date(), name: "Deleted candidate" }));
    expect(r).toMatchObject({ email: null, status: "deleted_candidate", view: null, edit: null, when: null });
  });

  it("names the date that matters: expiry for a link, completion for an interview", () => {
    expect(row(person({})).when?.text).toMatch(/^Expires /);
    expect(row(person({ tokenExpiresAt: new Date(NOW - DAY) })).when?.text).toMatch(/^Expired /);
    expect(row(person({ status: "completed", completedAt: new Date() })).when?.text).toMatch(/^Completed /);
  });
});

describe("sorting the table", () => {
  const r = (id: string, name: string, lastActivity: number, status: CandidateRowView["status"] = "invited") => ({ ...row(person({ id, name })), lastActivity, status });
  const rows = [r("a", "carol", 1), r("b", "Alice", 3, "completed"), r("c", "bob", 2, "started")];

  it("keeps the suggested order until a header is chosen", () => {
    expect(sortRows(rows, null).map((x) => x.id)).toEqual(["a", "b", "c"]);
  });

  it("sorts names without regard to case, both ways", () => {
    expect(sortRows(rows, { key: "name", dir: "asc" }).map((x) => x.name)).toEqual(["Alice", "bob", "carol"]);
    expect(sortRows(rows, { key: "name", dir: "desc" }).map((x) => x.name)).toEqual(["carol", "bob", "Alice"]);
  });

  it("puts live interviews before finished ones before unused links", () => {
    expect(sortRows(rows, { key: "status", dir: "asc" }).map((x) => x.id)).toEqual(["c", "b", "a"]);
  });

  it("cycles a header ascending, descending, then back; last activity starts with the newest", () => {
    expect(nextSort(null, "name")).toEqual({ key: "name", dir: "asc" });
    expect(nextSort({ key: "name", dir: "asc" }, "name")).toEqual({ key: "name", dir: "desc" });
    expect(nextSort({ key: "name", dir: "desc" }, "name")).toBeNull();
    expect(nextSort(null, "activity")).toEqual({ key: "activity", dir: "desc" });
    expect(sortRows(rows, nextSort(null, "activity")).map((x) => x.id)).toEqual(["b", "c", "a"]);
  });
});

describe("the candidates table", () => {
  const people = [
    person({ id: "done", name: "Budi", status: "completed", completedAt: new Date(NOW - DAY) }),
    person({ id: "done2", name: "Citra", status: "completed", completedAt: new Date(NOW) }),
    person({ id: "new", name: "Ada Lovelace" }),
  ];

  it("is a table with sortable column headers and a row header per person", () => {
    const out = html(people);
    expect(out).toContain("<table");
    for (const col of ["Name", "Email", "Status", "Expiry or date", "Decision", "Last activity"]) expect(out).toMatch(new RegExp(`aria-sort="none"[^>]*><button[^>]*>${col}`));
    expect(out.match(/<th scope="row"/g)).toHaveLength(3);
  });

  it("has one primary button: Review for the first person waiting", () => {
    const out = html(people);
    const table = out.replace(/<dialog[\s\S]*?<\/dialog>/g, "");
    expect(table.match(/ui-btn-primary/g)).toHaveLength(1);
    expect(table).toMatch(/<a aria-label="Review for Budi" class="ui-btn ui-btn-primary/);
  });

  it("sends View details straight to the candidate page", () => {
    expect(html(people)).toMatch(/<a aria-label="View details for Ada Lovelace"[^>]*href="\/dashboard\/candidates\/new"/);
  });

  it("opens each row with a named button, closed at first", () => {
    const out = html(people);
    expect(out).toContain('aria-label="Show more about Ada Lovelace"');
    expect(out).toMatch(/aria-expanded="false" aria-controls="cand-more-new"/);
    expect(out).toMatch(/<tr id="cand-more-new" hidden=""/);
  });

  it("puts Edit on an unused invite only", () => {
    const out = html(people);
    expect(out).toContain('aria-label="Edit Ada Lovelace&#x27;s invite"');
    expect(out).not.toContain("Edit Budi&#x27;s invite");
  });

  it("shows the first ten in the chosen order and offers the rest", () => {
    const many = Array.from({ length: 12 }, (_, i) => person({ id: `p${i}`, name: `Person ${i}` }));
    const out = html(many);
    expect(out.match(/<th scope="row"/g)).toHaveLength(10);
    expect(out).toContain("Show 2 more");
  });
});
