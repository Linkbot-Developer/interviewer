import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stageMeetingPlatformLine } from "@/components/candidate/wording";
import { readSource, REPO_ROOT } from "./read-source";

const page = readSource("src/app/dashboard/candidates/[id]/page.tsx");

describe("only a recruiter's click writes a stage decision", () => {
  const files = ["src/components/review/stage-decision-bar.tsx", "src/components/review/next-link-sheet.tsx"];
  const reviewDir = path.join(REPO_ROOT, "src/components/review");
  it("no other review file and not the page calls a stage action", () => {
    const callers = [...readdirSync(reviewDir).map((f) => `src/components/review/${f}`), "src/app/dashboard/candidates/[id]/page.tsx", "src/components/transcript.tsx"]
      .filter((f) => /\b(advanceStage|holdStage|rejectStage|shortlistStage|sendNextLink|cancelStage|rescheduleStage)\b/.test(readSource(f).replace(/^import .*$/gm, "")))
      .sort();
    expect(callers).toEqual([...files].sort());
  });
  it("in the bar, run() is only reached from choose() and the confirm button's onClick, never from an effect or timer", () => {
    const src = readSource(files[0]!);
    expect(src).not.toMatch(/useEffect/);
    expect(src).not.toMatch(/setTimeout\([^)]*run\(/);
    expect(src).toMatch(/const choose = /);
    expect(src).toMatch(/onClick=\{\(\) => choose\(c\)\}/);
    expect(src).toMatch(/onClick=\{\(\) => run\(asking, /);
  });
  it("the next-link sheet only sends from a button click", () => {
    const src = readSource(files[1]!);
    expect(src).not.toMatch(/useEffect\([^)]*(send|sendNextLink)\(/);
    expect(src).toMatch(/onClick=\{\(\) => send\("link"\)\}/);
    expect(src).toMatch(/onClick=\{\(\) => send\("calendar"\)\}/);
  });
});

describe("page wiring for stages (source)", () => {
  it("validates ?stage=N through pickStage and never reads data from the number itself", () => {
    expect(page).toContain("pickStage(app, sp.stage, id, view.canSecondRate)");
    expect(page).not.toMatch(/Number\(sp\.stage\)/);
  });
  it("shows no stage information to a blind second rater", () => {
    expect(page).toMatch(/const here = multi && !view\.canSecondRate/);
  });
  it("uses the approved whole-application texts (R7) for recruiters, verbatim", () => {
    const w = readSource(".mission/uiux/artifacts/legal/approved-wording.md");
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

describe("valid HTML nesting on the stage page (a hydration mismatch otherwise)", () => {
  it("the StageTrack (div, ol) is never inside the header subtitle, which PageHeader renders in a <p>", () => {
    const sub = page.slice(page.indexOf("subtitle={"), page.indexOf("</PageHeader>") > 0 ? page.indexOf("</PageHeader>") : page.indexOf("/>", page.indexOf("subtitle={")));
    expect(sub).not.toContain("<StageTrack");
    expect(readSource("src/components/ui/page-header.tsx")).toMatch(/<p [^>]*>\{subtitle\}<\/p>/);
  });
  it("the review components put no block element inside a <p>", () => {
    for (const f of ["src/components/review/next-link-sheet.tsx", "src/components/review/stage-decision-bar.tsx", "src/app/dashboard/candidates/[id]/page.tsx"]) {
      for (const m of readSource(f).matchAll(/<p[ >][^]*?<\/p>/g)) expect(m[0].replace(/^<p[^>]*>/, ""), f).not.toMatch(/<(div|ul|ol|p|button|form|table)[ >]/);
    }
  });
});
