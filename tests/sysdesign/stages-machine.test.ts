import { describe, expect, it } from "vitest";
import { transition, type StageCtx } from "@/lib/stages/machine";
import { STAGE_EVENTS, STAGE_STATES, type StageEvent, type StageState } from "@/lib/stages/types";

// b1 step 3: the transition TABLE. Every (state x event) pair has an expected result, written here by hand and
// independent of the implementation. "-" = refused; "<state>" = moves there; "erase:<state>" = stays, erases the application.

const canonical: StageCtx = {
  mode: "gated",
  isFinal: false,
  singleStage: false,
  kind: "ai",
  predecessorProceeded: true,
  nextStageStarted: false,
  interrupted: false,
  acknowledged: false,
  confirmed: true,
  applicationRejected: false,
  windowOpenNow: true,
  hasConsent: false,
};

type Cell = "-" | StageState | `erase:${StageState}` | `same:${StageState}`;
const S = STAGE_STATES;
const only = (pairs: Partial<Record<StageState, Cell>>): Record<StageState, Cell> => Object.fromEntries(S.map((s) => [s, pairs[s] ?? "-"])) as Record<StageState, Cell>;
const erase = Object.fromEntries(S.map((s) => [s, `erase:${s}`])) as Record<StageState, Cell>;

// Canonical context: a middle stage of a gated, multi-stage, AI application, nothing unusual.
const EXPECTED: Record<StageEvent, Record<StageState, Cell>> = {
  window_opens: only({ planned: "open" }),
  window_closes: only({ planned: "missed", open: "missed" }),
  candidate_starts: only({ open: "started" }),
  candidate_finishes: only({ started: "completed" }),
  recruiter_advance: only({ completed: "advanced", held: "advanced" }),
  recruiter_hold: only({ completed: "held", advanced: "held", shortlisted: "held" }),
  recruiter_reject: only({ planned: "rejected", open: "rejected", started: "rejected", completed: "rejected", held: "rejected", advanced: "rejected", missed: "rejected" }), // shortlisted: an explicit refusal (fix round 1)
  recruiter_shortlist: only({}), // not the final stage
  recruiter_reschedule: only({ planned: "planned", open: "open", missed: "open" }),
  recruiter_cancel: only({ planned: "cancelled", open: "cancelled", started: "cancelled", missed: "cancelled" }),
  candidate_withdraws: erase,
  recruiter_reopen: only({ started: "open" }),
  recruiter_regenerate_link: only({ open: "open" }),
  meeting_withdraw_consent: only({}), // AI stage: nothing to withdraw
  import_transcript: only({}), // AI stage
  recruiter_clear_decision: only({}), // multi-stage: no clearing
  recruiter_close_application: only({ completed: "same:completed", held: "same:held", advanced: "same:advanced", missed: "same:missed", cancelled: "same:cancelled" }),
};

function cell(state: StageState, event: StageEvent, ctx: StageCtx): Cell {
  const r = transition(state, event, ctx);
  if ("refused" in r) return "-";
  if (r.effects.includes("erase_application")) return `erase:${r.next}`;
  if (r.effects.includes("close_application")) return `same:${r.next}`;
  return r.next;
}

describe("transition table (canonical context)", () => {
  it("the expected table is exhaustive: every state x event has an entry", () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...STAGE_EVENTS].sort());
    for (const e of STAGE_EVENTS) expect(Object.keys(EXPECTED[e]).sort(), e).toEqual([...STAGE_STATES].sort());
  });

  it("matches the table for all pairs (100% of state x event)", () => {
    let pairs = 0;
    for (const event of STAGE_EVENTS) {
      for (const state of STAGE_STATES) {
        pairs++;
        expect(cell(state, event, canonical), `${state} x ${event}`).toBe(EXPECTED[event][state]);
      }
    }
    expect(pairs).toBe(STAGE_STATES.length * STAGE_EVENTS.length);
  });

  it("a refusal always carries a reason and leaves no effects", () => {
    for (const event of STAGE_EVENTS) for (const state of STAGE_STATES) {
      const r = transition(state, event, canonical);
      if ("refused" in r) expect(r.reason.length, `${state} x ${event}`).toBeGreaterThan(0);
    }
  });
});

describe("context variants", () => {
  it("a final stage shortlists from completed or held, and cannot proceed", () => {
    const c = { ...canonical, isFinal: true };
    expect(cell("completed", "recruiter_shortlist", c)).toBe("shortlisted");
    expect(cell("held", "recruiter_shortlist", c)).toBe("shortlisted");
    expect(cell("advanced", "recruiter_shortlist", c)).toBe("-");
    expect(cell("completed", "recruiter_advance", c)).toBe("-");
  });

  it("a single-stage (combined) application: no proceed, shortlist/hold/reject as today, clear decision allowed", () => {
    const c = { ...canonical, mode: "combined" as const, singleStage: true, isFinal: true, confirmed: false };
    expect(cell("completed", "recruiter_advance", c)).toBe("-");
    expect(cell("completed", "recruiter_shortlist", c)).toBe("shortlisted");
    expect(cell("completed", "recruiter_reject", c)).toBe("rejected"); // no confirmation needed
    for (const s of ["held", "shortlisted", "rejected"] as const) expect(cell(s, "recruiter_clear_decision", { ...c, applicationRejected: s === "rejected" }), s).toBe("completed");
    expect(cell("completed", "recruiter_clear_decision", c)).toBe("-");
  });

  it("reject on a multi-stage application needs confirmation", () => {
    expect(cell("completed", "recruiter_reject", { ...canonical, confirmed: false })).toBe("-");
    expect(cell("completed", "recruiter_reject", { ...canonical, confirmed: true })).toBe("rejected");
  });

  it("an interrupted stage cannot be proceeded, shortlisted or rejected without acknowledgement; hold is allowed", () => {
    const c = { ...canonical, interrupted: true, isFinal: false };
    expect(cell("completed", "recruiter_advance", c)).toBe("-");
    expect(cell("completed", "recruiter_reject", c)).toBe("-");
    expect(cell("completed", "recruiter_hold", c)).toBe("held");
    const acked = { ...c, acknowledged: true };
    expect(cell("completed", "recruiter_advance", acked)).toBe("advanced");
    expect(cell("completed", "recruiter_reject", acked)).toBe("rejected");
    expect(cell("completed", "recruiter_shortlist", { ...acked, isFinal: true })).toBe("shortlisted");
    expect(cell("completed", "recruiter_shortlist", { ...c, isFinal: true })).toBe("-");
  });

  it("reopen: from started always, from completed only when interrupted", () => {
    expect(cell("completed", "recruiter_reopen", canonical)).toBe("-");
    expect(cell("completed", "recruiter_reopen", { ...canonical, interrupted: true })).toBe("open");
  });

  it("a later stage opens only when the predecessor proceeded", () => {
    expect(cell("planned", "window_opens", { ...canonical, predecessorProceeded: false })).toBe("-");
    expect(cell("missed", "recruiter_reschedule", { ...canonical, windowOpenNow: false })).toBe("planned");
  });

  it("a held stage that was proceeded is held again only while the next stage has not started", () => {
    expect(cell("advanced", "recruiter_hold", { ...canonical, nextStageStarted: true })).toBe("-");
    const r = transition("advanced", "recruiter_hold", canonical);
    expect("effects" in r && r.effects).toContain("cancel_next_stage");
  });

  it("a rejected application refuses every recruiter and candidate event except withdraw (and clear on single-stage)", () => {
    const c = { ...canonical, applicationRejected: true };
    for (const event of STAGE_EVENTS) for (const state of STAGE_STATES) {
      if (event === "candidate_withdraws") continue;
      expect(cell(state, event, c), `${state} x ${event}`).toBe("-");
    }
    expect(cell("completed", "candidate_withdraws", c)).toBe("erase:completed");
  });

  it("meeting stage: no start; meeting_withdraw_consent (stage-scoped) and import_transcript", () => {
    const m = { ...canonical, kind: "meeting" as const, hasConsent: true };
    expect(cell("open", "candidate_starts", m)).toBe("-");
    expect(cell("open", "meeting_withdraw_consent", m)).toBe("cancelled");
    expect(cell("completed", "meeting_withdraw_consent", m)).toBe("cancelled");
    expect(cell("planned", "meeting_withdraw_consent", m)).toBe("-");
    // stage-scoped: it erases this stage's data and cancels later stages, never the application
    const w = transition("completed", "meeting_withdraw_consent", m);
    expect("effects" in w && w.effects).toEqual(expect.arrayContaining(["erase_stage_data", "cancel_later_stages", "void_links", "cancel_calendar"]));
    expect("effects" in w && w.effects).not.toContain("erase_application");
    // every other withdrawal erases the whole application, from every state, for a meeting stage too
    for (const s of STAGE_STATES) expect(cell(s, "candidate_withdraws", m), s).toBe(`erase:${s}`);
    expect(cell("open", "import_transcript", m)).toBe("completed");
    expect(cell("planned", "import_transcript", m)).toBe("-");
    expect(cell("missed", "import_transcript", m)).toBe("-");
    expect(cell("cancelled", "import_transcript", m)).toBe("-");
    expect(cell("open", "import_transcript", { ...m, hasConsent: false })).toBe("-");
    expect(cell("open", "import_transcript", { ...m, predecessorProceeded: false })).toBe("-");
  });

  it("proceed in gated mode creates the next stage; reject cascades; withdraw erases", () => {
    const fx = (s: StageState, e: StageEvent, c = canonical) => {
      const r = transition(s, e, c);
      return "effects" in r ? r.effects : [];
    };
    expect(fx("completed", "recruiter_advance")).toContain("create_next_stage");
    expect(fx("completed", "recruiter_advance", { ...canonical, mode: "scheduled" })).toContain("create_next_stage");
    expect(cell("open", "candidate_starts", { ...canonical, otherSessionStarted: true })).toBe("-");
    expect(cell("missed", "recruiter_reschedule", { ...canonical, predecessorProceeded: false })).toBe("planned");
    expect(fx("completed", "recruiter_reject")).toEqual(expect.arrayContaining(["cancel_other_sessions", "void_links", "cancel_calendar"]));
    expect(fx("completed", "candidate_withdraws")).toContain("erase_application");
    expect(fx("started", "recruiter_cancel")).toContain("clear_session_hash");
  });
});
