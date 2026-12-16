import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CandidateFlow } from "@/components/candidate/flow";
import { Lobby } from "@/components/candidate/lobby";
import { inShort } from "@/components/candidate/notice-parts";
import { applyStageView, platformLine, stageVersionOk } from "@/components/candidate/stage-map";
import { StageStatePage } from "@/components/candidate/stage-pages";
import { stageTimes } from "@/components/candidate/stage-time";
import type { CandidateConfig, Stage, StageInfo } from "@/components/candidate/types";
import * as W from "@/components/candidate/wording";
import { WITHDRAW_MESSAGE, withdrawOutcome } from "@/components/candidate/withdraw-result";
import { stagesMaxRetentionDays } from "@/lib/retention";

// Stages, candidate side (s2 f4-candidate): the approved R texts equal the fixture, each stage view maps to the right page,
// and combined and single-stage links render exactly as they did before.

const root = path.join(import.meta.dirname, "..", "..");
const src = (file: string) => readFileSync(path.join(root, file), "utf8");
const approved = JSON.parse(src("tests/uiux/candidate-wording.fixture.json")) as Record<string, string>;

const ph: W.Ctx = { agency: "{agency}", days: "{N}", contact: "{contact}", provider: "{Provider}" };
const fill = (text: string, values: Record<string, string>) => Object.entries(values).reduce((out, [k, v]) => out.split(`{${k}}`).join(v), text);

describe("approved wording, section R (rev 6): the source text equals the fixture", () => {
  // L4 is two sentences (rev 6.1); both ship.
  const L4_FIRST = approved["R1.L4"]!.split(". ")[0]! + ".";
  const L4_SECOND = approved["R1.L4"]!.slice(L4_FIRST.length + 1);

  it("R1. the stage block: L1, L2 by mode and position, L3, L4, L5", () => {
    const lines = (m: number, kind: W.StageNextKind) => W.stageBlockLines(m, kind);
    const base = [fill(approved["R1.L1"]!, { M: "3" })];
    expect(lines(3, "contact_if_next")).toEqual([...base, approved["R1.L2.gated"], approved["R1.L3"], approved["R1.L4"], approved["R1.L5"]]);
    expect(lines(3, "next_planned")).toEqual([...base, approved["R1.L2.scheduled"], approved["R1.L3"], approved["R1.L4"], approved["R1.L5"]]);
    expect(lines(3, "none")).toEqual([...base, approved["R1.L2.final"], approved["R1.L3"], approved["R1.L4"], approved["R1.L5"]]);
    expect(W.stageHeading(2, 3, "Deep dive")).toBe("This is stage 2 of 3: Deep dive");
  });

  it("R1. L4: both sentences show, word for word the approved text (the second went on with t77's green continuity canary)", () => {
    expect(W.L4_FIRST).toBe(true);
    expect(W.L4_SECOND).toBe(true);
    expect(L4_SECOND).toBe("It is not told your scores or what you said.");
    for (const kind of ["none", "contact_if_next", "next_planned"] as const) expect(W.stageBlockLines(3, kind)).toContain(approved["R1.L4"]);
    const wording = src("src/components/candidate/wording.ts");
    expect(wording).toContain(L4_FIRST);
    expect(wording).toContain(L4_SECOND);
  });

  it("R2. the consent line names this stage and the people in other stages", () => {
    expect(W.stageConsentLabel(ph)).toBe(approved.R2);
    expect(W.stageConsentLabel(ph)).toContain("in this stage");
    expect(W.stageConsentLabel(ph)).toContain("assessed by AI against this role's criteria");
  });

  it("R3. how long it is kept, In short fact 5, and the stop bullet", () => {
    const kept = W.stageKeptFor({ ...ph, capDays: 180 });
    expect(kept.lead).toBe(fill(approved["R3.kept.lead"]!, { cap: "180" }));
    expect(kept.intro).toBe(approved["R3.kept.intro"]);
    expect(kept.items).toEqual([approved["R3.kept.1"], approved["R3.kept.2"], approved["R3.kept.3"]]);
    expect(W.stageInShortKept(ph)).toBe(approved["R3.short5"]);
    expect(W.STAGE_CHOICE_STOP).toBe(approved["R3.stop"]);
  });

  it("R3. In short keeps facts 1 to 4 and swaps only fact 5", () => {
    const single = inShort(ph);
    const multi = inShort(ph, true);
    expect(multi).toHaveLength(5);
    expect(multi.slice(0, 4)).toEqual(single.slice(0, 4));
    expect(multi[4]).toBe(approved["R3.short5"]);
    expect(single[4]).not.toBe(multi[4]);
  });

  it("R4. the closing retention paragraph, with and without a contact", () => {
    expect(W.flat(W.stageRetentionAndRights({ ...ph, capDays: 180 }))).toBe(fill(approved.R4!, { cap: "180" }));
    expect(W.flat(W.stageRetentionAndRights({ ...ph, capDays: 180, contact: null })).endsWith("contact the recruiter at {agency}.")).toBe(true);
  });

  it("R16. what is kept follows the code: creation and link-expiry dates and session statuses, not the plan, titles or stage times", () => {
    const kept = W.stageKeptFor({ ...ph, capDays: 180 });
    expect(kept.items[0]).toBe(approved["R3.kept.1"]);
    expect(kept.items[1]).toBe(approved["R3.kept.2"]);
    expect(W.withdrawnStages(ph)[1]).toBe(approved["R7.withdrawn.2"]);
    for (const old of ["its stages and their dates", "stage plan", "its stages, status and dates"]) {
      expect(kept.items.join(" ")).not.toContain(old);
      expect(W.withdrawnStages(ph).join(" ")).not.toContain(old);
    }
    const wording = src("src/components/candidate/wording.ts");
    expect(wording).not.toContain("its stages and their dates");
  });

  it("R16.6 A. the retention cap is said in R3 and R4, and the planned-stage promise carries 'unless the {cap} days have passed'; {cap} is the server's value", () => {
    for (const retentionDays of [10, 30]) {
      const cap = stagesMaxRetentionDays(retentionDays);
      const ctx = { ...ph, days: retentionDays, capDays: cap };
      const lead = W.stageKeptFor(ctx).lead;
      expect(lead).toContain(`In any case, we delete them no later than ${cap} days after your application was created.`);
      expect(lead).toContain(`We do not delete them before a stage that is planned or open has taken place, unless the ${cap} days have passed.`);
      expect(W.flat(W.stageRetentionAndRights(ctx))).toContain(`In any case, we delete them no later than ${cap} days after your application was created.`);
    }
    expect([stagesMaxRetentionDays(10), stagesMaxRetentionDays(30)]).toEqual([60, 180]);
    // The page hands the server's number down; the components never compute or hardcode it.
    expect(src("src/app/i/[token]/page.tsx")).toContain("retentionCapDays: stagesMaxRetentionDays(cfg?.retentionDays ?? 30)");
    for (const file of ["notice-parts.tsx", "flow.tsx", "stage-pages.tsx", "stage-view.tsx"]) expect(src(`src/components/candidate/${file}`), file).not.toMatch(/stagesMaxRetentionDays|\b180\b|6 \*/);
  });

  it("without the cap number (no value from the server) no cap is claimed, and the older promise reads as before", () => {
    const lead = W.stageKeptFor(ph).lead;
    expect(lead).not.toContain("In any case");
    expect(lead).toContain("We do not delete them before a stage that is planned or open has taken place. If you are invited");
  });

  it("R5. the scheduled next step, the cancelled page, and the unchanged states", () => {
    expect(W.nextStepsScheduled(ph, 2, 3, "{title}", "{date}")).toEqual([approved["R5.scheduled.1"], fill(approved["R5.scheduled.2"]!, { "N+1": "2", M: "3" })]);
    expect(W.STAGE_CANCELLED.title).toBe(approved["R5.cancelled.title"]);
    expect(W.STAGE_CANCELLED.text).toBe(approved["R5.cancelled.text"]);
    expect(W.STAGE_NOT_OPEN_TITLE).toBe("This interview is not open yet");
    expect(W.STAGE_CONFIRMING_TITLE).toBe("Your next step is being confirmed");
    expect(W.STAGE_CLOSED_TITLE).toBe("The time for this interview has passed");
    expect(W.stageFinished(1, 3)).toBe("Stage 1 of 3 is finished");
  });

  it("R5. the gated and final closing text is the single-stage D2 sentence, unchanged", () => {
    expect(W.nextSteps({ ...ph, agency: "Harbour" })).toBe("A recruiter at Harbour reads the transcript and decides the next step. The AI does not make that decision. If there is a next step, the recruiter will contact you.");
  });

  it("R7. the whole-application erase confirmation and the withdrawn page", () => {
    expect(`${W.STAGE_WITHDRAW_QUESTION} ${W.STAGE_WITHDRAW_CONSEQUENCE}`).toBe(approved["R7.confirm"]);
    expect(W.withdrawnStages(ph)).toEqual([approved["R7.withdrawn.1"], approved["R7.withdrawn.2"], approved["R7.withdrawn.3"]]);
  });

  it("R8. the meeting stage's retention bullet and agreed status; the other six bullets are unchanged", () => {
    const single = W.meetingPoints(ph, false, ["Service"]);
    const multi = W.meetingPoints(ph, false, ["Service"], true);
    expect(multi).toHaveLength(single.length);
    expect(W.flat(multi[4]!)).toBe(approved["R8.g25"]);
    multi.forEach((point, i) => {
      if (i !== 4) expect(W.flat(point)).toBe(W.flat(single[i]!));
    });
    expect(W.meetingStatus(ph, true).agreed).toBe(approved["R15.1"]);
    expect(W.meetingStatus(ph).agreed).not.toBe(approved["R15.1"]);
    expect(W.meetingStatus(ph, true).pending).toBe(W.meetingStatus(ph).pending);
  });
});

describe("time for a stage link", () => {
  // 07:00 UTC on Friday 18 December 2026 is 14:00 in Jakarta and 15:00 in Singapore.
  const at = Date.UTC(2026, 11, 18, 7, 0);
  const base = { at, opensAt: at - 10 * 60_000, hasPlannedStart: true, agency: "Harbour & Finch Recruitment" };

  it("shows the candidate's time first, and the agency's when it differs", () => {
    const t = stageTimes({ ...base, candidateTz: "Asia/Jakarta", agencyTz: "Asia/Singapore" });
    expect(t.when).toBe("Friday 18 December, 14:00");
    expect(t.zoneLine).toBe("Your time (Jakarta, GMT+7).");
    expect(t.agencyLine).toBe("In Singapore, where Harbour & Finch Recruitment is based, that is 15:00 (GMT+8).");
    expect(t.inSentence).toBe("Friday 18 December at 14:00, your time (Jakarta)");
    expect(t.joinFrom).toBe("13:50");
  });

  it("shows one zone when both are the same, and names the day when the agency's day differs", () => {
    expect(stageTimes({ ...base, candidateTz: "Asia/Singapore", agencyTz: "Asia/Singapore" }).agencyLine).toBeNull();
    const late = Date.UTC(2026, 11, 18, 17, 30);
    const t = stageTimes({ ...base, at: late, opensAt: late - 10 * 60_000, candidateTz: "America/New_York", agencyTz: "Asia/Singapore" });
    expect(t.when).toBe("Friday 18 December, 12:30");
    expect(t.agencyLine).toContain("Saturday 19 December, 01:30");
  });

  it("does not claim a join time when the server gave only the opening time", () => {
    expect(stageTimes({ ...base, hasPlannedStart: false, candidateTz: "Asia/Jakarta", agencyTz: "Asia/Jakarta" }).joinFrom).toBeNull();
  });
});

describe("each stage view maps to one page (approved R6)", () => {
  const views: StageInfo["view"][] = ["open", "not_open_yet", "confirming", "closed", "cancelled", "done", "withdrawn"];
  const lobby: Stage = { kind: "lobby" };

  it("returns today's stage untouched without a stage context", () => {
    for (const stage of [{ kind: "lobby" }, { kind: "used" }, { kind: "expired" }, { kind: "room", mode: "voice" }, { kind: "meeting" }, { kind: "closed", reason: "completed" }] as Stage[]) {
      expect(applyStageView(stage, undefined, null)).toBe(stage);
    }
  });

  it("keeps the usual stage while the stage is open", () => {
    expect(applyStageView(lobby, { view: "open" }, null)).toBe(lobby);
    expect(applyStageView({ kind: "room", mode: "text" }, { view: "open" }, null)).toEqual({ kind: "room", mode: "text" });
  });

  it("never reaches the lobby, the room or the meeting consent before the stage is open", () => {
    for (const kind of ["lobby", "room", "meeting", "used", "expired"] as const) {
      const stage = (kind === "room" ? { kind, mode: "voice" } : { kind }) as Stage;
      for (const view of ["not_open_yet", "confirming", "closed", "cancelled"] as const) expect(applyStageView(stage, { view }, null)).toEqual({ kind: "stage_state", view });
    }
  });

  it("shows a finished stage's closing page with its own reason", () => {
    expect(applyStageView({ kind: "used" }, { view: "done" }, "completed")).toEqual({ kind: "closed", reason: "completed" });
    expect(applyStageView({ kind: "used" }, { view: "done" }, null)).toEqual({ kind: "closed", reason: null });
  });

  it("an erased multi-stage application shows the withdrawn page on any of its links, even one that was 'invalid' (no job)", () => {
    for (const stage of [{ kind: "invalid" }, { kind: "lobby" }, { kind: "used" }, { kind: "expired" }, { kind: "closed", reason: "completed" }] as Stage[]) {
      expect(applyStageView(stage, { view: "withdrawn" }, null)).toEqual({ kind: "withdrawn" });
    }
  });

  it("a finished stage stays 'done' (its closing page) even when the link would otherwise read used or invalid; only a session that did not happen is 'cancelled'", () => {
    expect(applyStageView({ kind: "used" }, { view: "done" }, "completed")).toEqual({ kind: "closed", reason: "completed" });
    expect(applyStageView({ kind: "invalid" }, { view: "done" }, "candidate_ended")).toEqual({ kind: "closed", reason: "candidate_ended" });
    // The page maps the server's word and invents none: 'cancelled' appears nowhere but as the server's view.
    expect(src("src/components/candidate/stage-map.ts").match(/"cancelled"/g)).toHaveLength(1);
  });

  it("page.tsx asks for the stage context of an erased link too, and gives the withdrawn page its stage", () => {
    const page = src("src/app/i/[token]/page.tsx");
    expect(page).toMatch(/found && \(job \|\| found\.deletedAt\) \? await loadStageContext\(db, found\)/);
    expect(page).toMatch(/stageInfo\.view === "withdrawn"/);
  });

  it("covers every view the server can send", () => {
    for (const view of views) expect(applyStageView(lobby, { view }, null)).toBeTruthy();
  });
});

const config: CandidateConfig = {
  token: "t".repeat(32),
  agencyName: "Harbour & Finch Recruitment",
  logo: null,
  jobTitle: "Senior Frontend Engineer",
  lengthMinutes: 30,
  timeFactor: 100,
  allowText: false,
  roundCount: 6,
  language: "en-US",
  languageLabel: "English",
  firstName: "Priya",
  retentionDays: 30,
  privacyContact: "privacy@harbourfinch.example",
  processors: [{ name: "Vercel (hosting)", receives: "everything you send to this site", when: "always" }],
  caps: { ai: true, serverTts: false, serverStt: false, avatar: "local" },
  noticeVersion: "test-version",
};
// A stage link carries t77's composed stage version (approved R9).
const STAGE_VERSION = "test-version#stages.1";
const plannedStart = Date.UTC(2026, 11, 18, 7, 0);
const stageOf = (over: Partial<StageInfo> = {}): StageInfo => ({
  stageN: 2,
  stageM: 3,
  title: "Deep dive",
  windowStart: plannedStart - 10 * 60_000,
  windowEnd: plannedStart + 60 * 60_000,
  plannedStart,
  lengthMin: 35,
  agencyTz: "Asia/Jakarta",
  view: "open",
  nextStepKind: "contact_if_next",
  ...over,
});
const stageConfig = (over: Partial<StageInfo> = {}): CandidateConfig => ({ ...config, noticeVersion: STAGE_VERSION, retentionCapDays: 180, stage: stageOf(over) });

/** The visible words of a static render, in order. */
const words = (html: string) =>
  html
    .replace(/<\/(li|p|h[1-6]|summary|div|label|section|ul|button|span)>/g, "$& ")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
const flow = (cfg: CandidateConfig, stage: Stage) => words(renderToStaticMarkup(h(CandidateFlow, { config: cfg, initialStage: stage })));
const lobbyHtml = (cfg: CandidateConfig) => renderToStaticMarkup(h(Lobby, { config: cfg, onJoined: () => {}, onUnavailable: () => {} }));

describe("the stage lobby", () => {
  const html = lobbyHtml(stageConfig());
  const text = words(html);

  it("names the stage and its date, in the agency's zone on the first render", () => {
    expect(text).toContain("Stage 2 of 3");
    expect(text).toContain("Deep dive");
    expect(text).toContain("Senior Frontend Engineer at Harbour & Finch Recruitment");
    expect(text).toContain("Friday 18 December, 14:00");
    expect(text).toContain("About 35 minutes. You can join from 13:50.");
  });

  it("puts the stage block open, above 'In short', with the approved lines", () => {
    const block = text.indexOf("This is stage 2 of 3: Deep dive");
    expect(block).toBeGreaterThan(0);
    expect(block).toBeLessThan(text.indexOf("In short"));
    for (const line of W.stageBlockLines(3, "contact_if_next")) expect(text).toContain(line);
    const blockHtml = html.slice(html.indexOf('id="stage-block"') - 40, html.indexOf("In short"));
    expect(blockHtml).not.toContain("<details");
  });

  it("uses the stage consent and the multi-stage fact 5 and retention text", () => {
    const ctx: W.Ctx = { agency: config.agencyName, days: 30, contact: config.privacyContact };
    expect(text).toContain(W.stageConsentLabel(ctx));
    expect(text).not.toContain(W.consentLabel(ctx));
    expect(text).toContain(W.stageInShortKept(ctx));
    expect(text).toContain(W.stageKeptFor({ ...ctx, capDays: 180 }).lead);
    expect(text).toContain("In any case, we delete them no later than 180 days after your application was created.");
    expect(text).toContain(W.STAGE_CHOICE_STOP);
  });

  it("leaves the checkbox unticked and the AI disclosure in place", () => {
    expect(html).toMatch(/<input type="checkbox"[^>]*>/);
    expect(html).not.toMatch(/<input type="checkbox"[^>]*checked/);
    expect(text).toContain(W.AI_INTRO);
  });

  it("changes the lead-in line by what follows the stage", () => {
    expect(words(lobbyHtml(stageConfig({ stageN: 3, nextStepKind: "none" })))).toContain(W.stageBlockLines(3, "none")[1]);
    expect(words(lobbyHtml(stageConfig({ nextStepKind: "next_planned" })))).toContain(W.stageBlockLines(3, "next_planned")[1]);
  });
});

describe("combined and single-stage links are exactly today's flow", () => {
  const html = lobbyHtml(config);
  const text = words(html);
  const ctx: W.Ctx = { agency: config.agencyName, days: 30, contact: config.privacyContact };

  it("shows today's job hero, consent and retention, and no stage text", () => {
    expect(text).toContain("Senior Frontend Engineer");
    expect(text).toContain("This is a 30-minute interview in English. It has 6 short parts.");
    expect(text).toContain(W.consentLabel(ctx));
    expect(text).toContain(W.keptFor(ctx).lead);
    expect(text).toContain(W.CHOICE_STOP);
    // R3.kept.intro is the same sentence as today's A8 intro, so it may appear on a single-stage page.
    for (const key of Object.keys(approved).filter((k) => /^R[1-8]/.test(k) && k !== "R1.L4" && k !== "R3.kept.intro")) {
      const sentence = approved[key]!.split("{")[0]!.trim();
      if (sentence.length > 30) expect(text, key).not.toContain(sentence);
    }
    expect(text).not.toContain("This is stage");
    expect(html).not.toContain('id="stage-block"');
  });

  it("closes with today's page: no stage line, D2 next step, single-stage retention and erase", () => {
    const closed = flow(config, { kind: "closed", reason: "completed" });
    expect(closed).toContain("Thank you, Priya");
    expect(closed).toContain(W.nextSteps(ctx));
    expect(closed).toContain(W.flat(W.retentionAndRights(ctx)));
    expect(closed).not.toContain("is finished");
    expect(closed).not.toContain("your last stage ends");
  });

  it("withdraws with today's text, and the stage pages are not reachable without a stage context", () => {
    const gone = flow(config, { kind: "withdrawn" });
    for (const paragraph of W.withdrawnAi(ctx)) expect(gone).toContain(paragraph);
    expect(gone).not.toContain("every stage");
    expect(src("src/components/candidate/stage-map.ts")).toMatch(/if \(!info\) return stage;/);
  });
});

describe("the stage states (R5, R6): one page each, no notice and no consent", () => {
  const stub = h("button", { type: "button" }, "Stop and delete my data");
  const page = (view: "not_open_yet" | "confirming" | "closed" | "cancelled", over: Partial<StageInfo> = {}) => renderToStaticMarkup(h(StageStatePage, { config: stageConfig({ view, ...over }), view, withdraw: stub }));

  it("not open yet: the stage, when it opens, the join time and 'nothing to do'", () => {
    const t = words(page("not_open_yet"));
    expect(t).toContain("This interview is not open yet");
    expect(t).toContain("Stage 2 of 3: Deep dive");
    expect(t).toContain("It opens on Friday 18 December at 14:00, your time (Jakarta). You can join from 13:50.");
    expect(t).toContain("Come back to this link then. There is nothing to do before that.");
  });

  it("not open yet: without a time from the server it still says it is not open and names none", () => {
    const t = words(page("not_open_yet", { windowStart: undefined, plannedStart: undefined }));
    expect(t).toContain("Come back to this link then.");
    expect(t).not.toContain("It opens on");
  });

  it("confirming: the agency has not confirmed it yet", () => {
    const t = words(page("confirming"));
    expect(t).toContain("Your next step is being confirmed");
    expect(t).toContain("The time for this stage has started, but Harbour & Finch Recruitment has not confirmed it yet. Please check this link again in a little while.");
  });

  it("closed: when it was, and how to arrange a new time", () => {
    const t = words(page("closed"));
    expect(t).toContain("The time for this interview has passed");
    expect(t).toContain("It was on Friday 18 December at 14:00, your time (Jakarta). To arrange a new time, contact the recruiter.");
  });

  it("cancelled: the approved text, with no reason and no 'rejected'", () => {
    const t = words(page("cancelled"));
    expect(t).toContain(W.STAGE_CANCELLED.title);
    expect(t).toContain(W.STAGE_CANCELLED.text);
    expect(t).not.toMatch(/reject|declined|not selected|unsuccessful|cancelled because/i);
  });

  it("every state shows the contact line and 'Your data' with the erase control, and never the notice or the checkbox", () => {
    for (const view of ["not_open_yet", "confirming", "closed", "cancelled"] as const) {
      const html = page(view);
      const t = words(html);
      expect(t, view).toContain("privacy@harbourfinch.example");
      expect(t, view).toContain("Your data");
      expect(t, view).toContain("Stop and delete my data");
      expect(html, view).not.toContain('type="checkbox"');
      expect(t, view).not.toContain("I understand that an AI will interview me");
      expect(t, view).not.toContain("Your interviewer is an AI");
      expect(t, view).not.toContain("In short");
    }
  });

  it("the flow gives every state the whole-application erase, and reaches them only through stage_state", () => {
    for (const view of ["not_open_yet", "confirming", "closed", "cancelled"] as const) {
      const t = flow(stageConfig({ view }), { kind: "stage_state", view });
      expect(t, view).toContain("Stop and delete my data");
      expect(t, view).not.toContain("I understand that an AI");
    }
    expect(src("src/components/candidate/flow.tsx")).toMatch(/<StageStatePage config=\{config\} view=\{stage\.view\} withdraw=\{<WithdrawButton stages /);
  });
});

describe("the closing page for a stage (R4, R5)", () => {
  const closed: Stage = { kind: "closed", reason: "completed" };
  const ctx: W.Ctx = { agency: config.agencyName, days: 30, contact: config.privacyContact };

  it("gated: 'Stage 1 of 3 is finished', the D2 next step, the R4 retention paragraph", () => {
    const t = flow(stageConfig({ stageN: 1, nextStepKind: "contact_if_next" }), closed);
    expect(t).toContain("Thank you, Priya");
    expect(t).toContain("Stage 1 of 3 is finished");
    expect(t).toContain(W.nextSteps(ctx));
    expect(t).toContain(W.flat(W.stageRetentionAndRights({ ...ctx, capDays: 180 })));
    expect(t).toContain("In any case, we delete them no later than 180 days after your application was created.");
    expect(t).toContain("You can close this window now.");
    expect(t).not.toContain("is booked for");
  });

  it("scheduled: the R5 text with the next session's stage, title and date in the candidate's time", () => {
    const t = flow(stageConfig({ stageN: 1, nextStepKind: "next_planned", nextStageStart: plannedStart, nextStageTitle: "Deep dive" }), closed);
    expect(t).toContain("A recruiter at Harbour & Finch Recruitment reads the transcript and decides the next step. The AI does not make that decision.");
    expect(t).toContain("Your next session, stage 2 of 3: Deep dive, is booked for Friday 18 December, 14:00, your time. It goes ahead only if the recruiter decides that you move on to it. If it does, you are asked for your consent again when it starts. If it does not go ahead, the link for it stops working.");
    expect(t).not.toContain("If there is a next step, the recruiter will contact you.");
  });

  it("scheduled without a date from the server falls back to the D2 sentence rather than inventing one", () => {
    const t = flow(stageConfig({ stageN: 1, nextStepKind: "next_planned" }), closed);
    expect(t).not.toContain("is booked for");
    expect(t).toContain("decides the next step");
  });

  it("final stage: D2 sentence and no next-session line", () => {
    const t = flow(stageConfig({ stageN: 3, nextStepKind: "none" }), closed);
    expect(t).toContain("Stage 3 of 3 is finished");
    expect(t).not.toContain("Your next session");
  });

  it("the finished stage's own reason line still shows (time limit)", () => {
    expect(flow(stageConfig({ stageN: 1 }), { kind: "closed", reason: "time_limit" })).toContain(W.CLOSING.time_limit!);
  });
});

describe("the erase (R7)", () => {
  it("the withdrawn page for a stage link is the multi-stage text", () => {
    const t = flow(stageConfig(), { kind: "withdrawn" });
    expect(t).toContain("Your data has been deleted");
    for (const paragraph of W.withdrawnStages({ agency: config.agencyName, days: 30, contact: config.privacyContact })) expect(t).toContain(paragraph);
  });

  it("a stage erase uses the whole-application confirmation in the light and the dark control, and calls the one withdraw route", () => {
    const flowSrc = src("src/components/candidate/flow.tsx");
    expect(flowSrc).toContain("stages ? W.STAGE_WITHDRAW_QUESTION : W.WITHDRAW_QUESTION");
    expect(flowSrc).toContain("stages ? `${W.STAGE_WITHDRAW_CONSEQUENCE}");
    expect(flowSrc).toContain(": W.WITHDRAW_CONSEQUENCE;");
    expect(flowSrc).toContain('"/api/interview/withdraw"');
    expect(src("src/components/candidate/room.tsx")).toContain("<WithdrawButton dark stages={Boolean(config.stage)}");
    expect(flowSrc).toContain('label="Stop and delete my data"');
    expect(flowSrc).toContain('confirmLabel="Yes, delete my data"');
  });
});

describe("what the erase says for each answer of the withdraw route", () => {
  it("200 and 401 are 'deleted' (a valid link only gets 401 once the application was erased); 429, 500 and no answer are three different 'not deleted' states", () => {
    expect(withdrawOutcome(200)).toBe("deleted");
    expect(withdrawOutcome(401)).toBe("deleted");
    expect(withdrawOutcome(429)).toBe("rate_limited");
    expect(withdrawOutcome(500)).toBe("failed");
    expect(withdrawOutcome(502)).toBe("failed");
    expect(withdrawOutcome(null)).toBe("offline");
    const messages = Object.values(WITHDRAW_MESSAGE);
    expect(new Set(messages).size).toBe(messages.length);
    expect(WITHDRAW_MESSAGE.rate_limited).toBe("Too many tries. Wait a few minutes and try again.");
    expect(WITHDRAW_MESSAGE.failed).toBe("We could not delete your data. Try again.");
    for (const message of messages) expect(message).not.toMatch(/\bdeleted\b|has been/);
  });

  it("the control moves on only for 'deleted', and shows the matching message otherwise, with the confirm kept so it can be retried", () => {
    const flowSrc = src("src/components/candidate/flow.tsx");
    expect(flowSrc).toContain('if (outcome === "deleted") onDone();');
    expect(flowSrc).toContain("else setError(WITHDRAW_MESSAGE[outcome]);");
    expect(flowSrc).toContain("return withdrawOutcome(response.status);");
    expect(flowSrc).toContain("return withdrawOutcome(null);");
    expect(src("src/components/candidate/withdraw-result.ts")).toContain('showing "deleted" is right');
  });
});

describe("the expired meeting stage link (r1 s2-dS1 S1, S2)", () => {
  const meeting = { providerLabel: "Zoom", meetingUrl: null, meetingAt: null, noticeVersion: "m1#stages.1", needsRecording: false, state: "agreed" as const };

  it("S1: after a withdrawal it never offers 'Withdraw my agreement', even if the consent time is still set", () => {
    const gone = { ...stageConfig(), meeting };
    gone.stage = { ...gone.stage!, meetingConsent: "withdrawn" };
    const t = flow(gone, { kind: "expired" });
    expect(t).toContain("You withdrew your agreement. This stage has ended.");
    expect(t).not.toContain("Withdraw my agreement");
    expect(t).toContain("Stop and delete my data");
    const still = { ...stageConfig(), meeting };
    still.stage = { ...still.stage!, meetingConsent: "agreed" };
    expect(flow(still, { kind: "expired" })).toContain("Withdraw my agreement");
  });

  it("S2: the result line takes focus and is a status region", () => {
    const flowSrc = src("src/components/candidate/flow.tsx");
    expect(flowSrc).toContain("if (done) result.current?.focus();");
    expect(flowSrc).toMatch(/<p ref=\{result\} role="status" tabIndex=\{-1\}/);
  });
});

describe("the meeting stage (R8)", () => {
  const meeting = { providerLabel: "Zoom", meetingUrl: null, meetingAt: null, noticeVersion: "m1#stages.1", needsRecording: false, state: "pending" as const };
  const t = flow({ ...stageConfig(), meeting }, { kind: "meeting" });

  it("puts the stage block above the meeting bullets, with the R8 retention bullet", () => {
    expect(t.indexOf("This is stage 2 of 3: Deep dive")).toBeGreaterThan(0);
    expect(t.indexOf("This is stage 2 of 3: Deep dive")).toBeLessThan(t.indexOf(W.MEETING_HEADING));
    expect(t).toContain("after your last stage ends, or after the agency decides not to continue with your application. It keeps a short audit record");
  });

  it("stays a plain list: nothing on the meeting page collapses", () => {
    expect(renderToStaticMarkup(h(CandidateFlow, { config: { ...stageConfig(), meeting }, initialStage: { kind: "meeting" } }))).not.toContain("<details");
  });

  it("an expired meeting link that was agreed offers the stage-only withdrawal and the every-stage erase (D-S1, r1 s2-f4 N2)", () => {
    const agreed = { ...meeting, state: "agreed" as const };
    const t = flow({ ...stageConfig(), meeting: agreed }, { kind: "expired" });
    expect(t).toContain(W.STAGE_MEETING_WITHDRAW_EFFECT);
    expect(t).toContain("Withdraw my agreement");
    expect(t).toContain("Stop and delete my data");
    const single = flow({ ...config, meeting: agreed }, { kind: "expired" });
    expect(single).toContain(W.MEETING_WITHDRAW_EFFECT);
    expect(single).not.toContain("Stop and delete my data");
  });

  it("D-S1: the agreed status is the approved alternative; a single-stage meeting keeps today's line", () => {
    const agreed = flow({ ...stageConfig(), meeting: { ...meeting, state: "agreed" } }, { kind: "meeting" });
    expect(agreed).toContain(fill(approved["R15.1"]!, { contact: "privacy@harbourfinch.example" }));
    expect(agreed).toContain("If you change your mind, this stage ends.");
    expect(agreed).not.toContain("deletes your data from every stage of this application");
    const plain = flow({ ...config, meeting: { ...meeting, state: "agreed" } }, { kind: "meeting" });
    expect(plain).toContain(W.MEETING_WITHDRAW_EFFECT);
    expect(plain).not.toContain("every stage");
  });

  it("R15.2: the text after a withdrawal equals the fixture, with the platform and the contact", () => {
    expect(W.stageMeetingWithdrawn(ph)).toBe(approved["R15.2"]);
    expect(W.stageMeetingWithdrawn({ ...ph, provider: undefined })).toContain("anything the meeting platform holds");
  });

  it("R15.2: after a withdrawal (t77's meetingConsent 'withdrawn') the page says the stage has ended and never offers 'I agree'", () => {
    const withdrawn = { ...stageConfig(), meeting: { ...meeting, state: "declined" as const } };
    withdrawn.stage = { ...withdrawn.stage!, meetingConsent: "withdrawn" };
    const html = renderToStaticMarkup(h(CandidateFlow, { config: withdrawn, initialStage: { kind: "meeting" } }));
    const t = words(html);
    expect(t).toContain("You withdrew your agreement. This stage has ended.");
    expect(t).toContain("To take part in this stage after all, contact privacy@harbourfinch.example.");
    expect(t).not.toMatch(/I agree|I decline|Withdraw my agreement|You can still agree here/);
    expect(t).toContain("Stop and delete my data");
  });

  it("R15.2: a candidate who declined before agreeing keeps the 'declined' line and may still agree", () => {
    const declined = { ...stageConfig(), meeting: { ...meeting, state: "declined" as const } };
    declined.stage = { ...declined.stage!, meetingConsent: "declined" };
    const t = words(renderToStaticMarkup(h(CandidateFlow, { config: declined, initialStage: { kind: "meeting" } })));
    expect(t).toContain("You declined. No transcript will be imported. You can still agree here if you change your mind.");
    expect(t).toContain("I agree");
    expect(t).not.toContain("This stage has ended");
  });

  it("R15.2: withdrawing from the agreed state never reuses 'declined', and a first decline is not a withdrawal", () => {
    const page = src("src/components/candidate/meeting-consent.tsx");
    expect(page).toContain('const wasAgreed = state === "agreed";');
    expect(page).toContain('if (config.stage && choice === "decline" && (wasAgreed || data.state === "deleted")) setWithdrawn(true);');
    expect(page).toContain("{!stageEnded && (");
  });

  it("R15.4: a meeting stage page has the extra withdraw bullet; a single-stage meeting page does not", () => {
    expect(W.STAGE_MEETING_CHOICE).toBe(approved["R15.4"]);
    expect(flow({ ...stageConfig(), meeting }, { kind: "meeting" })).toContain(W.STAGE_MEETING_CHOICE);
    expect(flow({ ...config, meeting }, { kind: "meeting" })).not.toContain(W.STAGE_MEETING_CHOICE);
  });

  it("R15.3: the platform sentence, one or several platforms, reaches the erase confirmation and the withdrawn page when any stage is a meeting", () => {
    const ctx = { agency: "{agency}", days: 0, contact: null };
    expect(W.stageMeetingPlatformLine(ctx)).toBe(approved["R15.3"]);
    expect(W.stageMeetingPlatformLine(ctx, 2)).toBe("This does not delete anything the meeting platforms hold in {agency}'s account.");
    expect(platformLine(stageConfig())).toBeUndefined();
    // meetingPlatformCount: the plural for more than one provider, the singular for one or when the server gives none.
    const counted = (n: number | undefined, hasMeetingStage?: boolean) => ({ ...stageConfig(), stage: { ...stageOf(), meetingPlatformCount: n, hasMeetingStage } });
    expect(platformLine(counted(2, true))).toBe("This does not delete anything the meeting platforms hold in Harbour & Finch Recruitment's account.");
    expect(platformLine(counted(3, true))).toContain("the meeting platforms hold");
    expect(platformLine(counted(1, true))).toBe("This does not delete anything the meeting platform holds in Harbour & Finch Recruitment's account.");
    expect(platformLine(counted(undefined, true))).toContain("the meeting platform holds");
    expect(platformLine(counted(0, false))).toBeUndefined();
    expect(flow(counted(2, true), { kind: "withdrawn" })).toContain("the meeting platforms hold in Harbour & Finch Recruitment's account.");
    expect(platformLine({ ...counted(2, true), meeting })).toContain("the meeting platforms hold");
    expect(platformLine({ ...stageConfig(), stage: { ...stageOf(), hasMeetingStage: true } })).toBe("This does not delete anything the meeting platform holds in Harbour & Finch Recruitment's account.");
    expect(platformLine({ ...stageConfig(), meeting })).toContain("meeting platform holds");
    expect(platformLine(config)).toBeUndefined();
    const withMeeting = flow({ ...stageConfig(), stage: { ...stageOf(), hasMeetingStage: true } }, { kind: "withdrawn" });
    expect(withMeeting).toContain("and your links no longer work. This does not delete anything the meeting platform holds in Harbour & Finch Recruitment's account.");
    expect(flow(stageConfig(), { kind: "withdrawn" })).not.toContain("meeting platform");
    expect(W.withdrawnStages(ph, 0)).toEqual([approved["R7.withdrawn.1"], approved["R7.withdrawn.2"], approved["R7.withdrawn.3"]]);
    const flowSrc = src("src/components/candidate/flow.tsx");
    expect(flowSrc).toContain("`${W.STAGE_WITHDRAW_CONSEQUENCE}${platformLine ? ` ${platformLine}` : \"\"}`");
    expect(flowSrc.match(/platformLine=\{platformLine\(config\)\}/g)!.length).toBeGreaterThanOrEqual(4);
    expect(src("src/components/candidate/room.tsx")).toContain("platformLine={platformLine(config)}");
  });

  it("R15.3: an expired meeting stage link still has 'Stop and delete my data', whatever the consent state", () => {
    for (const state of ["pending", "agreed", "declined"] as const) {
      const t = flow({ ...stageConfig(), meeting: { ...meeting, state } }, { kind: "expired" });
      expect(t, state).toContain("Stop and delete my data");
    }
    const gone = { ...stageConfig(), meeting: { ...meeting, state: "declined" as const } };
    gone.stage = { ...gone.stage!, meetingConsent: "withdrawn" };
    expect(flow(gone, { kind: "expired" })).toContain("You withdrew your agreement. This stage has ended.");
  });

  it("D-S1: the meeting stage page has 'Stop and delete my data' under 'Your data', in every state; a single-stage meeting page does not", () => {
    for (const state of ["pending", "agreed", "declined"] as const) {
      const t = flow({ ...stageConfig(), meeting: { ...meeting, state } }, { kind: "meeting" });
      expect(t, state).toContain("Your data");
      expect(t, state).toContain("Stop and delete my data");
    }
    expect(flow({ ...config, meeting }, { kind: "meeting" })).not.toContain("Stop and delete my data");
  });

  it("D-S1: 'Withdraw my agreement' on a stage keeps the page (it ends this stage only); the every-stage withdrawn page comes only from the erase", () => {
    const page = src("src/components/candidate/meeting-consent.tsx");
    expect(page).toContain('if (data.state === "deleted" && !config.stage) return onDeleted();');
    const flowSrc = src("src/components/candidate/flow.tsx");
    expect(flowSrc).toContain("if (config.stage) setDone(true);");
    expect(flowSrc).toMatch(/erase=\{config\.stage \? <WithdrawButton stages token=\{config\.token\}/);
  });

  it("the erase sends the link's token, so it works where there is no interview session (stage pages, the meeting page)", () => {
    expect(src("src/components/candidate/flow.tsx")).toContain("body: JSON.stringify({ token })");
    for (const file of ["flow", "room"]) expect(src(`src/components/candidate/${file}.tsx`)).not.toMatch(/<WithdrawButton(?![^>]*token=)/);
  });
});

describe("a stage link never carries the single-stage notice version (approved R9, r1 s2-f4 S1)", () => {
  const meeting = { providerLabel: "Zoom", meetingUrl: null, meetingAt: null, noticeVersion: "m1", needsRecording: false, state: "pending" as const };
  const noMarkLobby = { ...stageConfig(), noticeVersion: "test-version" };

  it("fails closed: with no stage marker the lobby refuses to start, with a plain message and no consent or checkbox", () => {
    const html = renderToStaticMarkup(h(CandidateFlow, { config: noMarkLobby, initialStage: { kind: "lobby" } }));
    const t = words(html);
    expect(t).toContain(W.STAGE_NOT_READY.title);
    expect(t).toContain(W.STAGE_NOT_READY.text);
    expect(html).not.toContain('type="checkbox"');
    expect(t).not.toContain("I understand that an AI will interview me");
    expect(t).not.toContain("Continue to device check");
  });

  it("fails closed on the meeting consent too (it reads the meeting version)", () => {
    const html = renderToStaticMarkup(h(CandidateFlow, { config: { ...stageConfig(), meeting }, initialStage: { kind: "meeting" } }));
    expect(words(html)).toContain(W.STAGE_NOT_READY.title);
    expect(html).not.toMatch(/I agree|I decline/);
  });

  it("an empty version (the page could not compose one) is refused too", () => {
    expect(stageVersionOk({ ...stageConfig(), noticeVersion: "" })).toBe(false);
  });

  it("starts normally with the stage version, and hands that version to the start request", () => {
    expect(stageVersionOk(stageConfig())).toBe(true);
    expect(words(renderToStaticMarkup(h(CandidateFlow, { config: stageConfig(), initialStage: { kind: "lobby" } })))).toContain("Continue to device check");
    expect(src("src/components/candidate/lobby.tsx")).toContain("noticeVersion: config.noticeVersion");
  });

  it("combined and single-stage links keep today's version and are never refused", () => {
    expect(stageVersionOk(config)).toBe(true);
    expect(stageVersionOk({ ...config, meeting })).toBe(true);
  });

  it("page.tsx takes the stage version from noticeVersionFor, for the AI and the meeting version alike", () => {
    const page = src("src/app/i/[token]/page.tsx");
    expect(page).toMatch(/import \{ noticeVersionFor(, sessionRecorded)? \} from "@\/lib\/stages\/notice";/);
    // One composed value feeds both: the AI link's noticeVersion and the meeting link's meeting.noticeVersion; a stage link whose version cannot be composed gets "".
    expect(page).toMatch(/const sessionNotice = known \? await noticeVersionFor\(db, found\)\.catch\(\(\) => \(stageInfo \? "" : null\)\) : null;/);
    expect(page).toMatch(/found\.kind !== "meeting"\) config\.noticeVersion = sessionNotice;/);
    expect(page).toMatch(/noticeVersion: sessionNotice \?\? effectiveMeetingNoticeVersion\(\)/);
  });
});

describe("one counter, not three, on a stage link (r1 s2-f4 S2)", () => {
  it("the stage lobby has no 'Step N of 3', and keeps 'Stage 2 of 3' and the R1 block heading", () => {
    const t = words(lobbyHtml(stageConfig()));
    expect(t).not.toMatch(/Step \d of 3/);
    expect(t).toContain("Stage 2 of 3");
    expect(t).toContain("This is stage 2 of 3: Deep dive");
  });

  it("the combined lobby keeps today's 'Step 1 of 3: Notice'", () => {
    expect(words(lobbyHtml(config))).toContain("Step 1 of 3: Notice");
  });
});

describe("what these pages never do", () => {
  const tsx = ["agency-mark", "flow", "lobby", "meeting-consent", "notice-parts", "room", "shell", "stage-pages", "stage-view", "step-line", "terminal-page"].map((f) => `src/components/candidate/${f}.tsx`);
  const ts = ["stage-map", "stage-time", "types", "wording"].map((f) => `src/components/candidate/${f}.ts`);
  const files = [...tsx, ...ts];
  const all = [...files, "src/app/i/[token]/page.tsx", "src/app/i/[token]/error.tsx"];

  it("calls no recruiter decision or stage action, and imports nothing from the dashboard", () => {
    for (const file of all) {
      const text = src(file);
      expect(text, file).not.toMatch(/advanceStage|holdStage|rejectStage|shortlistStage|decideStage|sendNextLink|inviteApplicant/);
      expect(text, file).not.toMatch(/from "@\/app\/dashboard/);
      expect(text, file).not.toContain("use server");
    }
  });

  it("reads the stage only: page.tsx imports loadStageContext and nothing else from the stage api, and no other file imports it", () => {
    expect(src("src/app/i/[token]/page.tsx")).toMatch(/import \{ loadStageContext \} from "@\/lib\/stages\/api";/);
    for (const file of files) expect(src(file), file).not.toMatch(/@\/lib\/stages\/api/);
  });

  it("holds no decision in the browser: nothing here posts to a stage route, and the page's only stage call is a read", () => {
    for (const file of files) expect(src(file), file).not.toMatch(/fetch\([^)]*stage/i);
    expect(src("src/app/i/[token]/page.tsx")).not.toMatch(/\.(insert|update|delete)\(/);
  });

  it("shows no recruiter-side or blind-rater state to a candidate", () => {
    for (const file of all) expect(src(file), file).not.toMatch(/blind|rater|\bratings?\b|shortlist|"proceed"|"rejected"/i);
  });

  it("never draws a StageTrack: the candidate's context holds only this stage's title, so there is no track to show", () => {
    for (const file of all) expect(src(file), file).not.toMatch(/StageTrack|stageTrack/);
  });

  it("every stage screen takes its text from wording.ts", () => {
    for (const file of ["stage-pages", "stage-view"]) expect(src(`src/components/candidate/${file}.tsx`), file).toMatch(/from "\.\/wording"/);
  });

  it("uses only the type, spacing and radius scales", () => {
    for (const file of ["stage-pages", "stage-view"]) {
      const text = src(`src/components/candidate/${file}.tsx`);
      expect(text, file).not.toMatch(/\b(?:p|m|px|py|mt|mb|ml|mr|gap|space-y|space-x)-(?:0\.5|1\.5|2\.5|5|7|9|10)\b/);
      expect(text, file).not.toMatch(/text-(?:xs|sm|base|lg|xl|2xl|3xl)\b|rounded-(?:md|lg|xl|2xl)\b/);
    }
  });
});
