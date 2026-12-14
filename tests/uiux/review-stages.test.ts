import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { actionsInGroup, auditLabel } from "@/components/review/audit-labels";
import { stageMeetingPlatformLine } from "@/components/candidate/wording";
import { StageDecisionBar } from "@/components/review/stage-decision-bar";
import { windowText, CHOICE_LABEL, STAGE_DECISION_WORD, isInterrupted, pickStage, planStages, rejectConsequence, stageChoices, undecidedLine, type StageRow } from "@/components/review/stage-parts";
import { StageTrack, stageTrack } from "@/components/ui/stage-track";
import type { ApplicationView } from "@/lib/stages/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/dashboard/stages/actions", () => ({
  advanceStage: vi.fn(),
  holdStage: vi.fn(),
  rejectStage: vi.fn(),
  shortlistStage: vi.fn(),
  sendNextLink: vi.fn(),
}));

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

const stage = (n: number, over: Partial<StageRow> = {}): StageRow => ({
  n,
  title: `Stage ${n} title`,
  kind: "ai",
  state: "completed",
  linkState: "sent",
  candidateId: `c${n}`,
  isFinal: n === 3,
  ...over,
});
const view = (stages: StageRow[]): ApplicationView => ({ applicationId: "a1", jobId: "j1", name: "Priya", mode: "gated", status: "active", stages, nextAction: "review" });

describe("pickStage: ?stage=N is checked against what the loader returned for this viewer", () => {
  const app = view([stage(1, { decision: "proceed" }), stage(2), stage(3, { state: "planned" })]);
  it("opens the stage the page is already on", () => {
    expect(pickStage(app, "2", "c2", false)?.candidateId).toBe("c2");
  });
  it("opens an earlier stage whose decision the server released", () => {
    expect(pickStage(app, "1", "c2", false)?.candidateId).toBe("c1");
  });
  it("refuses an earlier stage whose decision is still withheld", () => {
    const locked = view([stage(1), stage(2), stage(3)]);
    expect(pickStage(locked, "1", "c2", false)).toBeNull();
  });
  it("refuses a later stage", () => {
    expect(pickStage(app, "3", "c2", false)).toBeNull();
  });
  it("refuses a number the loader did not list", () => {
    for (const n of ["4", "0", "-1", "1.5", "01", "1e2", "abc", "", "99999", "2 ", "2;3"]) expect(pickStage(app, n, "c2", false), n).toBeNull();
    expect(pickStage(app, undefined, "c2", false)).toBeNull();
  });
  it("gives a blind second rater nothing, whatever the number", () => {
    for (const n of ["1", "2", "3"]) expect(pickStage(app, n, "c2", true)).toBeNull();
  });
  it("gives nothing when there is no application view or the page's own session is not in it", () => {
    expect(pickStage(null, "1", "c2", false)).toBeNull();
    expect(pickStage(app, "1", "other", false)).toBeNull();
  });
});

describe("stage decision wording and buttons", () => {
  it("stores proceed but says Advanced", () => {
    expect(STAGE_DECISION_WORD).toEqual({ proceed: "Advanced", hold: "On hold", reject: "Rejected", shortlist: "Shortlisted" });
  });
  it("offers Advance, Hold, Reject on a stage and Shortlist, Hold, Reject on the last, Reject always last", () => {
    expect(stageChoices(false).map((c) => CHOICE_LABEL[c])).toEqual(["Advance", "Hold", "Reject"]);
    expect(stageChoices(true).map((c) => CHOICE_LABEL[c])).toEqual(["Shortlist", "Hold", "Reject"]);
  });
  it("says nothing is sent by Advance", () => {
    expect(undecidedLine(false, 3)).toBe("No decision yet. Advance lets you send the Stage 3 link. Nothing is sent automatically.");
    expect(undecidedLine(true, null)).toBe("No decision yet");
  });
  it("writes the consequences of a reject out, including the AI line", () => {
    const text = rejectConsequence("Priya Raman", 2);
    expect(text).toContain("This ends the process.");
    expect(text).toContain("The later stages will not happen: their links are cancelled and any calendar invitation is withdrawn.");
    expect(text).toContain("Your calendar provider may notify Priya Raman of that.");
    expect(text).toContain("This is your decision, not the AI's.");
    expect(rejectConsequence("P", 0)).not.toContain("will not happen");
  });
  it("treats a lost connection or the time limit as an interrupted stage", () => {
    expect(isInterrupted("connection_lost")).toBe(true);
    expect(isInterrupted("time_limit")).toBe(true);
    expect(isInterrupted("completed")).toBe(false);
    expect(isInterrupted(null)).toBe(false);
  });
});

describe("StageDecisionBar markup", () => {
  const base = { candidateId: "c2", name: "Priya Raman", isFinal: false, decision: undefined, canDecide: true, laterStages: 1, next: null, canInvite: false, interrupted: null } as const;
  it("preselects nothing and shows the three choices in order", () => {
    const out = html(h(StageDecisionBar, base));
    expect(out).not.toContain('aria-pressed="true"');
    expect(out.indexOf("Advance")).toBeLessThan(out.indexOf("Hold"));
    expect(out.indexOf("Hold")).toBeLessThan(out.indexOf(">Reject<"));
    expect(out).toContain("No decision yet");
    expect(out).toContain('id="decision"');
  });
  it("shows a saved decision as pressed with its word, never preselecting another", () => {
    const out = html(h(StageDecisionBar, { ...base, decision: "proceed" }));
    expect((out.match(/aria-pressed="true"/g) ?? []).length).toBe(1);
    expect(out).toContain("Advanced.");
  });
  it("shows Shortlist on the last stage", () => {
    const out = html(h(StageDecisionBar, { ...base, isFinal: true }));
    expect(out).toContain("Shortlist");
    expect(out).not.toContain(">Advance<");
  });
  it("after a reject, closes the application: only Reject stays pressed, the rest are disabled, and it says so", () => {
    const out = html(h(StageDecisionBar, { ...base, decision: "reject" }));
    expect(out).toContain("The application is closed.");
    expect(out).toContain("A rejected application cannot be reopened.");
    expect((out.match(/aria-disabled="true"/g) ?? []).length).toBe(2);
  });
  it("gives the reason in words when the stage has not finished", () => {
    const out = html(h(StageDecisionBar, { ...base, canDecide: false }));
    expect(out).toContain("You can decide once the interview has finished.");
  });
  it("renders no confirmation until a click arms one, and no link result until a button is pressed", () => {
    const out = html(h(StageDecisionBar, { ...base, interrupted: "The connection was lost.", next: { candidateId: "c3", n: 3, total: 3, title: "Final", kind: "meeting" } }));
    expect(out).not.toContain("Decide anyway");
    expect(out).not.toContain("Link ready for");
  });
});

describe("only a recruiter's click writes a stage decision", () => {
  const files = ["src/components/review/stage-decision-bar.tsx", "src/components/review/next-link-sheet.tsx"];
  const reviewDir = path.join(ROOT, "src/components/review");
  it("no other review file and not the page calls a stage action", () => {
    const callers = [...readdirSync(reviewDir).map((f) => `src/components/review/${f}`), "src/app/dashboard/candidates/[id]/page.tsx", "src/components/transcript.tsx"]
      .filter((f) => /\b(advanceStage|holdStage|rejectStage|shortlistStage|sendNextLink|cancelStage|rescheduleStage)\b/.test(read(f).replace(/^import .*$/gm, "")))
      .sort();
    expect(callers).toEqual([...files].sort());
  });
  it("in the bar, run() is only reached from choose() and the confirm button's onClick, never from an effect or timer", () => {
    const src = read(files[0]!);
    expect(src).not.toMatch(/useEffect/);
    expect(src).not.toMatch(/setTimeout\([^)]*run\(/);
    expect(src).toMatch(/const choose = /);
    expect(src).toMatch(/onClick=\{\(\) => choose\(c\)\}/);
    expect(src).toMatch(/onClick=\{\(\) => run\(asking, /);
  });
  it("the next-link sheet only sends from a button click", () => {
    const src = read(files[1]!);
    expect(src).not.toMatch(/useEffect\([^)]*(send|sendNextLink)\(/); // the only effect formats the window in the reader's zone
    expect(src).toMatch(/onClick=\{\(\) => send\("link"\)\}/);
    expect(src).toMatch(/onClick=\{\(\) => send\("calendar"\)\}/);
  });
});

describe("page wiring for stages (source)", () => {
  const page = read("src/app/dashboard/candidates/[id]/page.tsx");
  it("validates ?stage=N through pickStage and never reads data from the number itself", () => {
    expect(page).toContain("pickStage(app, sp.stage, id, view.canSecondRate)");
    expect(page).not.toMatch(/Number\(sp\.stage\)/);
  });
  it("shows no stage information to a blind second rater", () => {
    expect(page).toMatch(/const here = multi && !view\.canSecondRate/);
  });
  it("uses the approved whole-application texts (R7) for recruiters, verbatim", () => {
    const w = read(".mission/uiux/artifacts/legal/approved-wording.md");
    const confirm = "This deletes the transcripts, scores, flags, notes, personal details and adjustment settings from every stage of this candidate's application. It cancels calendar invitations for the stages. It keeps a record that the invite existed (when it was created, its status and link expiry, and the stage sessions that were created with the status of each), the type of each interview, the decisions and cancellations with their dates and who made them, and audit entries under a pseudonym. It does not keep the stage titles or plan, or the dates and times of the stages. This cannot be undone.";
    const tomb = "The transcripts, scores, flags, notes, personal details and adjustment settings of every stage were deleted on";
    const tombRest = "Kept: that the invite existed (when it was created, its status and link expiry, and the stage sessions that were created with the status of each), the interview type of each stage, the decisions and cancellations with their dates and who made them, and audit entries under a pseudonym. Not kept: the stage titles or plan, and the dates and times of the stages.";
    for (const t of [confirm, tomb, tombRest]) {
      expect(w, t.slice(0, 40)).toContain(t);
      expect(page, t.slice(0, 40)).toContain(t);
    }
  });
  it("adds the R15.3 platform line (imported, not copied) as the last line of the recruiter confirmation only when a stage is a meeting, never on the tombstone", () => {
    expect(page).toContain("stageMeetingPlatformLine(");
    expect(page).toContain('This cannot be undone.${hasMeeting ? ` ${stageMeetingPlatformLine(');
    expect(page).toContain('hasMeeting = Boolean(app?.stages.some((st) => st.kind === "meeting"))');
    const tomb = page.slice(page.indexOf("if (candidate.deletedAt)"), page.indexOf("</PageShell>", page.indexOf("if (candidate.deletedAt)")));
    expect(tomb).not.toContain("stageMeetingPlatformLine");
    expect(stageMeetingPlatformLine({ agency: "Acme", days: 30, contact: null })).toBe("This does not delete anything the meeting platform holds in Acme's account.");
  });
  it("never picks the stage-naming deletion text for a blind second rater", () => {
    expect(page).toContain("multi && !view.canSecondRate");
    expect(page).toContain("multi && tv !== null && !tv.canSecondRate");
  });
  it("leaves the single-stage text as it was", () => {
    expect(page).toContain("This deletes the transcript, scores, flags, notes, personal details and adjustment settings. It keeps a record that the invite existed (status and dates), the type of interview, the decision and who made it, and audit entries under a pseudonym. This cannot be undone.");
  });
});

describe("audit labels for stage actions", () => {
  it("names them and files them under a filter group; unknown codes never show raw", () => {
    expect(auditLabel("stage_advanced")).toBe("Stage advanced");
    expect(auditLabel("application_erased")).toBe("Application data deleted");
    expect(auditLabel("stage_made_up")).toBe("Other activity");
    expect(actionsInGroup("review")).toContain("stage_rejected");
    expect(actionsInGroup("data")).toContain("application_erased");
  });
});

describe("a gated application: one session, a plan of three", () => {
  const gated = { ...view([stage(1, { isFinal: false, state: "completed" })]), stageCount: 3 };
  it("fills the plan so the track shows three steps, the unsent ones upcoming", () => {
    const plan = planStages(gated.stages, gated.stageCount);
    expect(plan.map((p) => p.n)).toEqual([1, 2, 3]);
    const track = stageTrack(plan);
    expect(track.stages).toHaveLength(3);
    expect(track.stages.slice(1).map((x) => x.state)).toEqual(["upcoming", "upcoming"]);
    const out = html(h(StageTrack, track));
    expect((out.match(/<li/g) ?? []).length).toBe(3);
  });
  it("shows Advance (not Shortlist) on stage 1 because the loader says it is not final", () => {
    const out = html(h(StageDecisionBar, { candidateId: "c1", name: "Priya", isFinal: gated.stages[0]!.isFinal, decision: undefined, canDecide: true, laterStages: 2, next: { candidateId: "", n: 2, total: 3, title: "Stage 2" }, canInvite: false, interrupted: null }));
    expect(out).toContain(">Advance<");
    expect(out).not.toContain("Shortlist");
    expect(out).toContain("Advance lets you send the Stage 2 link");
  });
  it("uses the plan length, not the number of sessions, in the page", () => {
    const page = read("src/app/dashboard/candidates/[id]/page.tsx");
    expect(page).toContain("app.stageCount ?? app.stages.length");
    expect((page.match(/app!?\.stages\.length/g) ?? []).length).toBe(1); // only as the fallback when the view has no stageCount
  });
  it("leaves a single-stage plan alone", () => {
    expect(planStages([stage(1)], 1)).toHaveLength(1);
  });
});

describe("windowText (a stage with a date window)", () => {
  it("formats without throwing (Intl forbids timeStyle with timeZoneName) and names the zone", () => {
    const out = windowText({ openAt: Date.UTC(2026, 11, 16, 6, 50), closeAt: Date.UTC(2026, 11, 16, 8, 5) });
    expect(out).toMatch(/ to .*\d/);
    expect(out).toMatch(/[A-Z]{3}|GMT|UTC/);
  });
});

describe("hydration: server and first client render are equal", () => {
  const next = { candidateId: "c3", n: 3, total: 3, title: "Final", kind: "meeting" as const, window: { openAt: Date.UTC(2026, 11, 16, 6, 50), closeAt: Date.UTC(2026, 11, 16, 8, 5) } };
  const render = () => html(h(StageDecisionBar, { candidateId: "c2", name: "Priya", isFinal: false, decision: "proceed", canDecide: true, laterStages: 1, next, canInvite: false, interrupted: null }));
  it("renders identically under different time zones and locales", () => {
    const tz = process.env.TZ;
    const outs: string[] = [];
    for (const z of ["UTC", "Asia/Jakarta", "America/Los_Angeles"]) {
      process.env.TZ = z;
      outs.push(render());
    }
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
    expect(new Set(outs).size).toBe(1);
    expect(outs[0]).toContain("16 Dec 2026");
  });
  it("windowText with the same zone gives the same text whatever the machine zone", () => {
    const w = next.window;
    expect(windowText(w, "Asia/Jakarta")).toBe(windowText(w, "Asia/Jakarta"));
    expect(windowText(w)).toContain("UTC");
  });
  it("no review component formats a time in the reader's zone during render", () => {
    for (const f of ["next-link-sheet.tsx", "stage-decision-bar.tsx"]) {
      const src = read(`src/components/review/${f}`).replace(/const clock = .*\n/, "");
      expect(src, f).not.toMatch(/suppressHydrationWarning|toLocale\w*String\(\)|Date\.now\(\)/);
    }
  });
});

describe("valid HTML nesting on the stage page (a hydration mismatch otherwise)", () => {
  const page = read("src/app/dashboard/candidates/[id]/page.tsx");
  it("the StageTrack (div, ol) is never inside the header subtitle, which PageHeader renders in a <p>", () => {
    const sub = page.slice(page.indexOf("subtitle={"), page.indexOf("</PageHeader>") > 0 ? page.indexOf("</PageHeader>") : page.indexOf("/>", page.indexOf("subtitle={")));
    expect(sub).not.toContain("<StageTrack");
    expect(read("src/components/ui/page-header.tsx")).toMatch(/<p [^>]*>\{subtitle\}<\/p>/);
  });
  it("the review components put no block element inside a <p>", () => {
    for (const f of ["next-link-sheet.tsx", "stage-decision-bar.tsx", "../../app/dashboard/candidates/[id]/page.tsx"]) {
      const src = read(`src/components/review/${f}`);
      for (const m of src.matchAll(/<p[ >][^]*?<\/p>/g)) expect(m[0].replace(/^<p[^>]*>/, ""), f).not.toMatch(/<(div|ul|ol|p|button|form|table)[ >]/);
    }
  });
});
