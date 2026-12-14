import { describe, expect, it } from "vitest";
import { ago, currentStage, filterRows, rowAction, rowChip, waitingLine } from "@/components/jobs/stages/pipeline-row";
import { checkSlots, clockIn, isValidZone, scheduleBlocker, windowFor, zonedToUtc } from "@/components/jobs/stages/schedule";
import { assignRound, hasStages, jobStageMode, jobStages, stagePresets, validateStagePlan, modeLabel, MODE_OPTIONS } from "@/components/jobs/stages/stage-plan";

// The presets and the check are the server's; these tests pin what the editor relies on from them.
const localPresets = stagePresets;
const localIssues = (g: Guide, mode: Parameters<typeof validateStagePlan>[1], stages: StageDef[]) => validateStagePlan(g, mode, stages).issues;
import { decisionKey } from "@/components/jobs/compare-cells";
import type { Guide } from "@/lib/guide/schema";
import type { PipelineRow, StageDef } from "@/lib/stages/types";

const round = (id: string, type: string, minutes = 5) => ({ id, type, title: id, goal: "g", minutes, questions: ["a", "b", "c"], competencies: [] });
const guide = { rounds: [round("r1", "intro", 3), round("r2", "behavioral"), round("r3", "technical"), round("r4", "situational"), round("r5", "candidate_questions", 3), round("r6", "wrap_up", 2)] } as unknown as Guide;

describe("mode options", () => {
  it("offers the three modes with combined first, as one sentence each", () => {
    expect(MODE_OPTIONS.map((o) => o.value)).toEqual(["combined", "scheduled", "gated"]);
    expect(modeLabel("combined")).toBe("All in one interview");
    for (const o of MODE_OPTIONS) expect(o.description.split(". ").length).toBe(1);
  });
});

describe("a job's stage plan", () => {
  it("is combined with no stages when the columns do not exist yet", () => {
    expect(jobStageMode({})).toBe("combined");
    expect(jobStages({})).toBeNull();
    expect(hasStages({})).toBe(false);
  });
  it("has stages from two up; one stage is not a pipeline", () => {
    const s = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}` }));
    expect(hasStages({ stageMode: "gated", stages: s(1) })).toBe(false);
    expect(hasStages({ stageMode: "gated", stages: s(3) })).toBe(true);
    expect(jobStageMode({ stageMode: "scheduled" })).toBe("scheduled");
    expect(jobStageMode({ stageMode: "nonsense" })).toBe("combined");
  });
});

describe("the local preset and validation shim", () => {
  it("puts the intro first, the closing rounds last, and every round in exactly one stage", () => {
    const [three, two] = localPresets(guide);
    expect(three!.stages).toHaveLength(3);
    expect(two!.stages).toHaveLength(2);
    expect(three!.stages[0]!.roundIds).toContain("r1");
    expect(three!.stages[2]!.roundIds).toEqual(expect.arrayContaining(["r5", "r6"]));
    expect(three!.stages.flatMap((s) => s.roundIds).sort()).toEqual(["r1", "r2", "r3", "r4", "r5", "r6"]);
    expect(localIssues(guide, "gated", three!.stages)).toEqual([]);
  });
  it("adds an AI stage's length up from its rounds", () => {
    const [three] = localPresets(guide);
    for (const s of three!.stages) expect(s.lengthMin).toBe(s.roundIds.reduce((n, id) => n + guide.rounds.find((r) => r.id === id)!.minutes, 0));
  });
  it("names the problems in plain sentences", () => {
    const stages: StageDef[] = [
      { id: "a", title: "Screen", roundIds: ["r1", "r2"], kind: "ai", lengthMin: 8 },
      { id: "b", title: "screen", roundIds: [], kind: "ai", lengthMin: 1 },
    ];
    const out = localIssues(guide, "scheduled", stages);
    expect(out).toContain("Stage 2 (screen) has no rounds.");
    expect(out.some((x) => x.startsWith('The round "r3" is not in any stage'))).toBe(true);
    expect(localIssues(guide, "combined", [])).toEqual(["Add at least one stage."]);
  });
  it("moves a round between stages and keeps it in exactly one", () => {
    const [three] = localPresets(guide);
    const moved = assignRound(guide, three!.stages, "r2", 2);
    expect(moved[2]!.roundIds).toContain("r2");
    expect(moved.flatMap((s) => s.roundIds).filter((id) => id === "r2")).toHaveLength(1);
  });
});

describe("schedule", () => {
  it("converts a time typed in a zone to UTC", () => {
    expect(zonedToUtc("2026-12-18T14:00", "Asia/Jakarta")).toBe(Date.UTC(2026, 11, 18, 7, 0));
    expect(zonedToUtc("2026-12-18T14:00", "Asia/Singapore")).toBe(Date.UTC(2026, 11, 18, 6, 0));
    expect(zonedToUtc("2026-07-01T09:00", "America/New_York")).toBe(Date.UTC(2026, 6, 1, 13, 0));
  });
  it("refuses an unknown zone and a malformed time instead of guessing", () => {
    expect(isValidZone("Mars/Base")).toBe(false);
    expect(zonedToUtc("2026-12-18T14:00", "Mars/Base")).toBeNull();
    expect(zonedToUtc("18 Dec 14:00", "Asia/Jakarta")).toBeNull();
  });
  it("shows the same instant in both zones", () => {
    const at = zonedToUtc("2026-12-18T14:00", "Asia/Jakarta")!;
    expect(clockIn(at, "Asia/Jakarta")).toBe("14:00");
    expect(clockIn(at, "Asia/Singapore")).toBe("15:00");
  });
  it("opens 10 minutes early and closes 30 minutes after the planned end", () => {
    const w = windowFor(1_000_000_000_000, 20);
    expect(w.openAt).toBe(1_000_000_000_000 - 10 * 60_000);
    expect(w.closeAt).toBe(1_000_000_000_000 + 50 * 60_000);
  });

  const slots = [{ title: "Screen", lengthMin: 20 }, { title: "Deep", lengthMin: 40 }, { title: "Final", lengthMin: 45 }];
  const now = Date.UTC(2026, 11, 1, 0, 0);
  const at = (d: number, h: number, m = 0) => Date.UTC(2026, 11, d, h, m);
  it("is valid for ordered future times with room between", () => {
    const c = checkSlots(slots, [at(10, 3), at(11, 3), at(12, 3)], now, "UTC");
    expect(c.every((x) => !x.error)).toBe(true);
    expect(scheduleBlocker(c)).toBeNull();
  });
  it("asks for every date, and for a future time", () => {
    expect(scheduleBlocker(checkSlots(slots, [at(10, 3), null, null], now, "UTC"))).toBe("Add a date and time for every stage.");
    expect(checkSlots(slots, [at(1, 0), at(11, 3), at(12, 3)], now, "UTC")[0]!.error).toBe("Pick a time in the future.");
  });
  const two = [{ title: "A", lengthMin: 5 }, { title: "B", lengthMin: 20 }];
  it("blocks windows that overlap", () => {
    expect(checkSlots(two, [at(10, 3), at(10, 3, 30)], now, "UTC")[1]!.error).toBe("Stage 2 must start after Stage 1 ends.");
  });
  it("only notes a tight gap on the same day, and says how long it is", () => {
    const tight = checkSlots(two, [at(10, 3), at(10, 3, 50)], now, "UTC")[1]!;
    expect(tight.error).toBeNull();
    expect(tight.note).toBe("Stage 1 ends about 03:05 and Stage 2 starts at 03:50. That leaves 45 minutes.");
    expect(checkSlots(two, [at(10, 3), at(10, 5)], now, "UTC")[1]).toEqual({ error: null, note: null });
    expect(checkSlots(two, [at(10, 23, 30), at(11, 0, 20)], now, "UTC")[1]!.note).toBeNull(); // different days: no note
  });
});

const stage = (n: number, state: PipelineRow["stages"][number]["state"], extra: Partial<PipelineRow["stages"][number]> = {}) => ({ n, title: `S${n}`, kind: "ai" as const, state, linkState: "sent" as const, candidateId: `c${n}`, ...extra });
const row = (over: Partial<PipelineRow>): PipelineRow => ({ applicationId: "a", name: "Priya Raman", email: "p@x.io", status: "active", stages: [stage(1, "completed"), stage(2, "planned"), stage(3, "planned")], waitingOn: "recruiter", nextAction: "advance", ...over });
const NOW = Date.UTC(2026, 11, 14, 12, 0);
const DAY = 86_400_000;
const advanced = [stage(1, "advanced"), stage(2, "planned"), stage(3, "planned")];

describe("pipeline rows", () => {
  it("finds where the person is", () => {
    expect(currentStage(row({}))!.n).toBe(1);
    expect(currentStage(row({ stages: advanced }))!.n).toBe(2);
  });
  it("says who we wait on, with words", () => {
    expect(waitingLine(row({ waitingSince: NOW - DAY }), NOW, "UTC")!.text).toBe("Waiting for you · finished 1 day ago");
    expect(waitingLine(row({ nextAction: "send_link", stages: advanced, waitingSince: NOW - 2 * DAY }), NOW, "UTC")!.text).toBe("Waiting for you to send the link · advanced 2 days ago");
    expect(waitingLine(row({ waitingOn: "candidate", nextAction: null, stages: [stage(1, "open"), stage(2, "planned"), stage(3, "planned")], waitingSince: Date.UTC(2026, 11, 8, 9) }), NOW, "UTC")!.text).toBe("Waiting for Priya · link sent 8 Dec");
    const scheduled = [stage(1, "advanced"), stage(2, "planned", { dateWindow: { openAt: Date.UTC(2026, 11, 18, 6, 50), closeAt: Date.UTC(2026, 11, 18, 8) } }), stage(3, "planned")];
    expect(waitingLine(row({ waitingOn: "scheduled", nextAction: null, stages: scheduled }), NOW, "UTC")!.text).toBe("Scheduled · Fri 18 Dec, 07:00 (your time)");
  });
  it("marks a stalled wait in words and an icon, never colour alone", () => {
    const line = waitingLine(row({ waitingOn: "candidate", nextAction: null, stages: [stage(1, "open", { stalledDays: 6 }), stage(2, "planned"), stage(3, "planned")], waitingSince: NOW - 6 * DAY }), NOW, "UTC")!;
    expect(line.stalled).toBe(true);
    expect(line.text.startsWith("Stalled 6 days · ")).toBe(true);
    expect(line.icon).toBe("alert");
  });
  it("reports a missed stage and a rejected application", () => {
    const missed = [stage(1, "advanced"), stage(2, "missed", { dateWindow: { openAt: 1, closeAt: NOW - 2 * DAY } }), stage(3, "planned")];
    expect(waitingLine(row({ waitingOn: null, nextAction: "reschedule", stages: missed }), NOW, "UTC")!.text).toBe("Time passed 2 days ago · not opened");
    expect(waitingLine(row({ status: "rejected", waitingOn: null, nextAction: null, stages: [stage(1, "rejected"), stage(2, "cancelled"), stage(3, "cancelled")] }), NOW, "UTC")!.text).toBe("Stage 2 link cancelled");
  });
  it("offers ONE button, taken from the server's hint, and never a decision", () => {
    expect(rowAction(row({ nextAction: "advance" }))).toMatchObject({ label: "Decide", href: "/dashboard/candidates/c1#decision", primary: true, kind: "link" });
    expect(rowAction(row({ nextAction: "review" }))).toMatchObject({ label: "Review", href: "/dashboard/candidates/c1" });
    expect(rowAction(row({ nextAction: "reschedule" }))).toMatchObject({ label: "Reschedule", kind: "reschedule" });
    expect(rowAction(row({ nextAction: null }))).toBeNull();
    for (const a of ["review", "advance", "send_link", "reschedule"] as const) {
      expect(rowAction(row({ nextAction: a, stages: advanced }))?.label ?? "").not.toMatch(/advance|reject|hold|shortlist/i);
    }
  });
  it("makes Send link primary only when we owe it, not when the candidate stalled", () => {
    expect(rowAction(row({ nextAction: "send_link", waitingOn: "recruiter", stages: advanced }))!.primary).toBe(true);
    expect(rowAction(row({ nextAction: "send_link", waitingOn: "candidate", stages: [stage(1, "advanced"), stage(2, "open", { stalledDays: 7 }), stage(3, "planned")] }))!.primary).toBe(false);
  });
  it("shows at most one chip", () => {
    expect(rowChip(row({ status: "rejected" }))).toBe("reject");
    expect(rowChip(row({ status: "shortlisted" }))).toBe("shortlist");
    expect(rowChip(row({ stages: [stage(1, "held", { decision: "hold" }), stage(2, "planned")] }))).toBe("hold");
    expect(rowChip(row({}))).toBeNull();
  });
  it("filters by who we wait on", () => {
    const rows = [row({ waitingOn: "recruiter" }), row({ waitingOn: "candidate" }), row({ waitingOn: "scheduled" })];
    expect(filterRows(rows, "all")).toHaveLength(3);
    expect(filterRows(rows, "you")).toHaveLength(1);
    expect(filterRows(rows, "candidates")).toHaveLength(1);
  });
  it("counts days in words", () => {
    expect(ago(NOW, NOW)).toBe("today");
    expect(ago(NOW - DAY, NOW)).toBe("1 day ago");
    expect(ago(NOW - 3 * DAY, NOW)).toBe("3 days ago");
  });
});

describe("decision labels", () => {
  it("maps every recorded decision, with proceed shown as Advanced", () => {
    expect(decisionKey(null)).toBe("no_decision");
    expect(decisionKey("proceed")).toBe("advanced");
    expect(decisionKey("shortlist")).toBe("shortlist");
    expect(decisionKey("hold")).toBe("hold");
    expect(decisionKey("reject")).toBe("reject");
  });
});
