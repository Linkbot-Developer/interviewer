import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { InviteDialog } from "@/components/jobs/invite-dialog";
import { PipelineList } from "@/components/jobs/stages/pipeline-list";
import { gatedKey } from "@/components/jobs/stages/stage-invite";
import { scheduleKey } from "@/components/jobs/stages/stage-schedule";
import { RoundStagePick, StageEditor } from "@/components/jobs/stages/stage-editor";
import { stagePresets } from "@/components/jobs/stages/stage-plan";
import { NewJobForm } from "@/components/new-job-form";
import type { Guide } from "@/lib/guide/schema";
import type { PipelineRow, StageDef } from "@/lib/stages/types";

vi.mock("@/app/dashboard/actions", () => ({ createInviteAction: vi.fn(), createJob: vi.fn() }));
vi.mock("@/app/dashboard/invites/actions", () => ({ adjustInvite: vi.fn(), updateInvitee: vi.fn(), withdrawInvite: vi.fn() }));
vi.mock("@/app/dashboard/stages/actions", () => ({ inviteApplicant: vi.fn(), sendNextLink: vi.fn(), rescheduleStage: vi.fn(), saveJobStages: vi.fn() }));

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

const round = (id: string, type: string, minutes = 5) => ({ id, type, title: id, goal: "g", minutes, questions: ["a", "b", "c"], competencies: [{ id: `${id}-c`, name: `${id} skill`, description: "d", weight: 3, rubric: { low: "l", mid: "m", high: "h" } }] });
const guide = { rounds: [round("r1", "intro", 3), round("r2", "behavioral"), round("r3", "technical"), round("r4", "situational"), round("r5", "wrap_up", 2)] } as unknown as Guide;
const stages: StageDef[] = [
  { id: "s1", title: "Screen", roundIds: ["r1", "r2"], kind: "ai", lengthMin: 8 },
  { id: "s2", title: "Deep dive", roundIds: ["r3", "r4"], kind: "ai", lengthMin: 10 },
  { id: "s3", title: "Final", roundIds: ["r5"], kind: "meeting", provider: "zoom", lengthMin: 45 },
];

describe("the source-scan guard: f2 files never write a decision", () => {
  const files = [
    ...readdirSync(path.join(ROOT, "src/components/jobs/stages")).map((f) => `src/components/jobs/stages/${f}`),
    "src/components/jobs/invite-dialog.tsx",
    "src/components/new-job-form.tsx",
    "src/components/guide-editor.tsx",
    "src/components/invite-panel.tsx",
    "src/app/dashboard/jobs/[id]/page.tsx",
  ];
  it("calls none of advanceStage, holdStage, rejectStage, shortlistStage", () => {
    for (const f of files) {
      const src = read(f);
      for (const name of ["advanceStage", "holdStage", "rejectStage", "shortlistStage"]) expect(src, `${f} mentions ${name}`).not.toContain(name);
    }
  });
});

describe("new job form: how the interview runs", () => {
  const out = html(h(NewJobForm));
  it("offers the three modes as radios named stageMode, with combined selected", () => {
    expect(out).toContain('name="stageMode"');
    for (const v of ["combined", "scheduled", "gated"]) expect(out).toContain(`value="${v}"`);
    expect(out).toMatch(/value="combined"[^>]*checked|checked[^>]*value="combined"/);
    expect(out).toContain("All in one interview");
  });
  it("shows no stage preset until a staged mode is picked", () => {
    expect(out).not.toContain('name="stagePreset"');
  });
  it("explains the modes one level deeper", () => {
    expect(out).toContain("Which one should I pick?");
  });
});

describe("invite dialog: combined regression and staged format", () => {
  it("a job without stages renders exactly today's panel, with no format line", () => {
    const out = html(h(InviteDialog, { jobId: "j", description: "d" }));
    expect(out).not.toContain("Format for this invitation");
    expect(out).toContain("Candidate name");
    expect(out).toContain("Adjustments for");
  });
  it("a gated job says only stage 1 is created now, lists locked stages, and hides adjustments it cannot send", () => {
    const out = html(h(InviteDialog, { jobId: "j", description: "d", stageJob: { mode: "gated", stages } }));
    expect(out).toContain("Format for this invitation");
    expect(out).toContain("job default");
    expect(out).toContain("Only the Stage 1 link is created now.");
    expect(out).toContain("Locked until you advance a person");
    expect(out).toContain("Stage 2 of 3: Deep dive");
    expect(out).toContain("Adjustments for");
    expect(out).toContain("Applies to the AI stages. Meeting stages are not adjusted.");
    expect(out).not.toContain("can’t be set on a staged invitation");
  });
  it("a scheduled job asks for a date and time for every stage and explains the next links", () => {
    const out = html(h(InviteDialog, { jobId: "j", description: "d", stageJob: { mode: "scheduled", stages } }));
    for (const n of [1, 2, 3]) expect(out).toContain(`Date and time for stage ${n}`);
    expect(out).toContain('aria-disabled="true"');
    expect(out).toContain("Enter a name.");
    expect(out).toContain("Create invitation");
    expect(out).toContain("The link for each later stage is made when you advance the person");
  });
  it("makes one idempotency key per open of the dialog", () => {
    const src = read("src/components/jobs/invite-dialog.tsx");
    expect(src).toMatch(/const openDialog = \(\) => \{\s*setKey\(crypto\.randomUUID\(\)\);[\s\S]*?setOpen\(true\);/);
    expect(read("src/components/jobs/stages/stage-schedule.tsx")).toContain("idempotencyKey: key");
    expect(read("src/components/jobs/stages/stage-invite.tsx")).toContain("idempotencyKey: gatedKey(idempotencyKey, r)");
  });
  it("gives each person in one open their own key", () => {
    expect(scheduleKey("open", 0)).not.toBe(scheduleKey("open", 1));
    expect(scheduleKey("open", 0).startsWith("open")).toBe(true);
    const a = gatedKey("open", { id: "r1", email: "a@x.com" });
    expect(gatedKey("open", { id: "r1", email: " A@x.com " })).toBe(a);
    expect(gatedKey("open", { id: "r1", email: "b@x.com" })).not.toBe(a);
    expect(gatedKey("open", { id: "r2", email: "a@x.com" })).not.toBe(a);
    // the scheduled form moves its key on after a success and when the email changes
    const src = read("src/components/jobs/stages/stage-schedule.tsx");
    expect(src).toMatch(/setSeq\(\(n\) => n \+ 1\);\s*setTimeFactor\(100\);\s*setName\(""\)/);
    expect(src).toMatch(/setEmail\(e\.target\.value\); setSeq/);
  });
  it("sends extra time, and never typed answers, in the staged invite calls, and offers extra time when scheduling", () => {
    expect(read("src/components/jobs/stages/stage-invite.tsx")).toContain("timeFactor: r.timeFactor, idempotencyKey");
    expect(read("src/components/jobs/stages/stage-schedule.tsx")).toContain("timeZone: tz, timeFactor, idempotencyKey");
    for (const f of ["stage-invite.tsx", "stage-schedule.tsx"]) expect(read(`src/components/jobs/stages/${f}`)).not.toContain("allowText");
    const sched = html(h(InviteDialog, { jobId: "j", description: "d", stageJob: { mode: "scheduled", stages } }));
    expect(sched).toContain("Adjustments");
    expect(sched).not.toMatch(/typed answers/i);
    const ai = stages.slice(0, 2);
    expect(html(h(InviteDialog, { jobId: "j", description: "d", stageJob: { mode: "gated", stages: ai } }))).not.toContain("Meeting stages are not adjusted");
  });
  it("keeps the pipeline row action at the default control size", () => {
    expect(read("src/components/jobs/stages/pipeline-list.tsx")).not.toMatch(/aria-label=\{`\$\{action\.label\}[^>]*size="sm"|size="sm"[^>]*aria-label=\{`\$\{action\.label\}/);
  });
});

const stage = (n: number, state: PipelineRow["stages"][number]["state"], extra: Partial<PipelineRow["stages"][number]> = {}) => ({ n, title: ["Screen", "Deep dive", "Final"][n - 1]!, kind: "ai" as const, state, linkState: "sent" as const, candidateId: `c${n}`, ...extra });
const row = (over: Partial<PipelineRow>): PipelineRow => ({ applicationId: "a1", name: "Priya Raman", email: "priya@example.com", status: "active", stages: [stage(1, "completed"), stage(2, "planned"), stage(3, "planned")], waitingOn: "recruiter", nextAction: "advance", ...over });

describe("pipeline", () => {
  it("draws a stage track, the waiting line and ONE button for the server's hint", () => {
    const out = html(h(PipelineList, { rows: [row({ waitingSince: 1 })] }));
    expect(out).toContain("Stage 1 of 3 · Screen");
    expect(out).toContain('aria-label="Stages"');
    expect(out).toContain("Waiting for you");
    expect(out.match(/>Decide</g)?.length).toBe(1);
    expect(out).toContain('href="/dashboard/candidates/c1#decision"');
  });
  it("never offers a decision from the pipeline", () => {
    const rows = (["review", "advance", "send_link", "reschedule", null] as const).map((nextAction, i) => row({ applicationId: `a${i}`, nextAction }));
    const out = html(h(PipelineList, { rows }));
    for (const word of ["Advance", "Reject", "Shortlist", "Hold"]) expect(out).not.toMatch(new RegExp(`<button[^>]*>[^<]*${word}`));
  });
  it("shows at most one chip per row", () => {
    const out = html(h(PipelineList, { rows: [row({ status: "rejected", waitingOn: null, nextAction: null, stages: [stage(1, "rejected"), stage(2, "cancelled"), stage(3, "cancelled")] })] }));
    expect(out.match(/ui-chip/g)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(out).toContain("Stage 2 link cancelled");
  });
  it("reads a blind second rater's row without any decision or application status", () => {
    // The server omits `decision` and maps decision states to completed for a blind rater; the row must read as "Review".
    const out = html(h(PipelineList, { rows: [row({ nextAction: "review", stages: [stage(1, "completed"), stage(2, "planned"), stage(3, "planned")] })] }));
    expect(out).toContain(">Review<");
    for (const word of ["Rejected", "Shortlisted", "On hold", "Advanced"]) expect(out).not.toContain(word);
  });
  it("says so when there is nobody, and offers the filter only with rows", () => {
    expect(html(h(PipelineList, { rows: [] }))).toContain("No candidates yet.");
    expect(html(h(PipelineList, { rows: [row({})] }))).toContain("Waiting on candidates");
  });
  it("uses the shared stageTrack mapping, not its own", () => {
    const src = read("src/components/jobs/stages/pipeline-list.tsx");
    expect(src).toContain("stageTrack(row.stages)");
    expect(src).toContain("StageTrack");
  });
});

describe("stage editor", () => {
  it("lists every round with a stage select, no dragging, and one issues note at most", () => {
    const out = html(h(StageEditor, { guide, mode: "gated", stages, onChange: () => undefined }));
    // one list: the editor itself no longer repeats the rounds; each round row carries its own stage select
    expect(out).not.toContain('id="round-stage-0"');
    expect(out).not.toContain("Which stage runs each round");
    expect(out).not.toContain("draggable");
    expect(out.match(/Fix these before publishing/g)?.length ?? 0).toBeLessThanOrEqual(1);
    const pick = html(h(RoundStagePick, { guide, stages, roundId: "r3", index: 2, onChange: () => undefined }));
    expect(pick).toContain('id="round-stage-2"');
    expect(pick).toMatch(/<option value="1" selected[^>]*>Stage 2: Deep dive/);
  });
  it("keeps the chosen preset's name instead of Custom", () => {
    const p = stagePresets(guide)[0]!;
    const out = html(h(StageEditor, { guide, mode: "gated", stages: p.stages, onChange: () => undefined }));
    expect(out).toMatch(new RegExp(`value="${p.id}"[^>]*checked|checked[^>]*value="${p.id}"`));
  });
  it("offers the server's presets plus Custom", () => {
    const out = html(h(StageEditor, { guide, mode: "gated", stages, onChange: () => undefined }));
    for (const p of stagePresets(guide)) expect(out).toContain(p.label);
    expect(out).toContain("Custom");
  });
  it("offers gaps as picks from earlier stages' competencies, with the safety sentence", () => {
    const out = html(h(StageEditor, { guide, mode: "gated", stages, onChange: () => undefined }));
    expect(out).toContain("Things to probe from earlier stages (optional)");
    expect(out).toContain("r1 skill");
    expect(out).toContain("It is never told earlier scores or answers.");
  });
  it("shows an AI stage's length as read-only and a meeting stage's as a choice", () => {
    const out = html(h(StageEditor, { guide, mode: "gated", stages, onChange: () => undefined }));
    expect(out).toContain("Added up from its rounds.");
    expect(out).toContain('id="st2-provider"');
  });
});

describe("review list: stage label from the loaders", () => {
  it("shows 'Stage n: title' with no total, and nothing for a plain session", async () => {
    const { NeedsReviewList } = await import("@/components/jobs/review-queue-list");
    const item = (stage: { n: number; title: string } | null) => ({ candidateId: "c", name: "Priya", email: "p@x.com", jobId: "j", jobTitle: "Engineer", kind: "meeting" as const, provider: "zoom" as const, mode: null, completedAt: 1, reportState: "pending", stage });
    const withStage = html(h(NeedsReviewList, { ready: [], waiting: [item({ n: 2, title: "Deep dive" })], second: [], interrupted: [], showAll: false }));
    expect(withStage).toContain("Stage 2: Deep dive");
    expect(withStage).not.toMatch(/Stage 2 of|of 3/);
    expect(html(h(NeedsReviewList, { ready: [], waiting: [item(null)], second: [], interrupted: [], showAll: false }))).not.toContain("Stage ");
  });
});
