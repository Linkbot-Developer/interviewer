import { describe, expect, it } from "vitest";
import { inShort } from "@/components/candidate/notice-parts";
import { applyStageView } from "@/components/candidate/stage-map";
import { stageTimes } from "@/components/candidate/stage-time";
import type { Stage } from "@/components/candidate/types";
import * as W from "@/components/candidate/wording";
import { stagesMaxRetentionDays } from "@/lib/retention";
import type { StageContext } from "@/lib/stages/types";
import { approved, fill, PLACEHOLDERS as ph } from "./candidate-fixtures";
import { readSource } from "./read-source";

describe("approved wording, section R (rev 6): the source text equals the fixture", () => {
  const L4_FIRST = approved["R1.L4"]!.split(". ")[0]! + ".";
  const L4_SECOND = approved["R1.L4"]!.slice(L4_FIRST.length + 1);

  it("R1. the stage block: L1, L2 by mode and position, L3, L4, L5", () => {
    const base = [fill(approved["R1.L1"]!, { M: "3" })];
    expect(W.stageBlockLines(3, "contact_if_next")).toEqual([...base, approved["R1.L2.gated"], approved["R1.L3"], approved["R1.L4"], approved["R1.L5"]]);
    expect(W.stageBlockLines(3, "next_planned")).toEqual([...base, approved["R1.L2.scheduled"], approved["R1.L3"], approved["R1.L4"], approved["R1.L5"]]);
    expect(W.stageBlockLines(3, "none")).toEqual([...base, approved["R1.L2.final"], approved["R1.L3"], approved["R1.L4"], approved["R1.L5"]]);
    expect(W.stageHeading(2, 3, "Deep dive")).toBe("This is stage 2 of 3: Deep dive");
  });

  it("R1. L4: both sentences show, word for word the approved text (the second went on with t77's green continuity canary)", () => {
    expect(L4_SECOND).toBe("It is not told your scores or what you said.");
    for (const kind of ["none", "contact_if_next", "next_planned"] as const) expect(W.stageBlockLines(3, kind)).toContain(approved["R1.L4"]);
    const wording = readSource("src/components/candidate/wording.ts");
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
    expect(readSource("src/components/candidate/wording.ts")).not.toContain("its stages and their dates");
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
    expect(readSource("src/app/i/[token]/page.tsx")).toContain("retentionCapDays: stagesMaxRetentionDays(cfg?.retentionDays ?? 30)");
    for (const file of ["notice-parts.tsx", "flow.tsx", "stage-pages.tsx", "stage-view.tsx"]) expect(readSource(`src/components/candidate/${file}`), file).not.toMatch(/stagesMaxRetentionDays|\b180\b|6 \*/);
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
  const views: StageContext["view"][] = ["open", "not_open_yet", "confirming", "closed", "cancelled", "done", "withdrawn"];
  const lobby: Stage = { kind: "lobby" };

  it("returns today's stage untouched without a stage context", () => {
    for (const stage of [{ kind: "lobby" }, { kind: "used" }, { kind: "expired" }, { kind: "room" }, { kind: "meeting" }, { kind: "closed", reason: "completed" }] as Stage[]) {
      expect(applyStageView(stage, undefined, null)).toBe(stage);
    }
  });

  it("keeps the usual stage while the stage is open", () => {
    expect(applyStageView(lobby, { view: "open" }, null)).toBe(lobby);
    expect(applyStageView({ kind: "room" }, { view: "open" }, null)).toEqual({ kind: "room" });
  });

  it("never reaches the lobby, the room or the meeting consent before the stage is open", () => {
    for (const kind of ["lobby", "room", "meeting", "used", "expired"] as const) {
      const stage = { kind } as Stage;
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
    expect(readSource("src/components/candidate/stage-map.ts").match(/"cancelled"/g)).toHaveLength(1);
  });

  it("page.tsx asks for the stage context of an erased link too, and gives the withdrawn page its stage", () => {
    const page = readSource("src/app/i/[token]/page.tsx");
    expect(page).toMatch(/found && \(job \|\| found\.deletedAt\) \? await loadStageContext\(db, found\)/);
    expect(page).toMatch(/stageInfo\.view === "withdrawn"/);
  });

  it("covers every view the server can send", () => {
    for (const view of views) expect(applyStageView(lobby, { view }, null)).toBeTruthy();
  });
});
