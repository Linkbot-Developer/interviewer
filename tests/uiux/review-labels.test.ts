import { describe, expect, it } from "vitest";
import { AUDIT_ACTION_LABELS, auditActor, auditDetail, competencyOf, groupActivity, auditLabel, isErasedId } from "@/components/review/audit-labels";

describe("audit labels (W-31)", () => {
  it("labels every action a recruiter can meet, from the approved list", () => {
    expect(auditLabel("decision_set")).toBe("Decision set");
    expect(auditLabel("reviewer_score_set")).toBe("Score set");
    expect(auditLabel("candidate_request")).toBe("Candidate request");
    expect(auditLabel("user_created")).toBe("User created");
    expect(auditLabel("user_disabled")).toBe("User disabled");
    expect(auditLabel("user_enabled")).toBe("User enabled");
    expect(auditLabel("user_role_changed")).toBe("User role changed");
    expect(auditLabel("user_password_reset")).toBe("User password reset");
    expect(auditLabel("login")).toBe("Signed in");
    expect(auditLabel("meeting_consent_given")).toBe("Candidate agreed to transcript use");
  });

  it("never prints a raw code: an unknown action becomes plain words", () => {
    const text = auditLabel("some_future_thing");
    expect(text).not.toMatch(/_/);
    expect(text).toBe("Other activity");
    expect(auditLabel("")).toBe("Other activity");
  });

  it("has no label with an underscore", () => {
    for (const v of Object.values(AUDIT_ACTION_LABELS)) expect(v).not.toMatch(/_/);
  });

  it("recognises pseudonymised candidate ids", () => {
    expect(isErasedId("erased_x7Qa")).toBe(true);
    expect(isErasedId("c_123")).toBe(false);
    expect(isErasedId(null)).toBe(false);
  });

  it("hides a score from old reviewer_score_set rows and turns decision codes into words", () => {
    expect(auditDetail("reviewer_score_set", "problem_solving: 4")).toBeNull();
    expect(auditDetail("second_rating_saved", "problem_solving")).toBeNull();
    expect(auditDetail("decision_set", "none → shortlist")).toBe("No decision → Shortlisted");
    expect(auditDetail("decision_set", "hold → none")).toBe("On hold → No decision");
    expect(auditDetail("note_saved", null)).toBeNull();
    expect(auditDetail("settings_updated", "agency name")).toBe("agency name");
  });
});

describe("auditActor", () => {
  it("names fixed actors and passes a recruiter email through", () => {
    expect(auditActor("candidate")).toEqual({ text: "Candidate", source: "from the candidate's link" });
    expect(auditActor("system")).toEqual({ text: "System" });
    expect(auditActor("unknown")).toEqual({ text: "Unknown person" });
    expect(auditActor("nadia@harbourfinch.example")).toEqual({ text: "nadia@harbourfinch.example" });
  });
});

describe("activity", () => {
  it("folds consecutive identical entries and counts them", () => {
    const row = (actor: string, action: string, detail: string | null = null) => ({ actor, action, detail });
    const groups = groupActivity([row("a@x", "candidate_viewed"), row("a@x", "candidate_viewed"), row("a@x", "candidate_viewed"), row("b@x", "candidate_viewed"), row("a@x", "candidate_viewed")]);
    expect(groups.map((g) => g.count)).toEqual([3, 1, 1]);
  });
  it("reads only the competency out of a score detail", () => {
    expect(competencyOf("problem_solving: 4")).toBe("problem_solving");
    expect(competencyOf("problem_solving")).toBe("problem_solving");
    expect(competencyOf(null)).toBeNull();
  });
});
