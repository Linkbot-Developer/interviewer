import { describe, expect, it } from "vitest";
import { platformLine, stageVersionOk } from "@/components/candidate/stage-map";
import * as W from "@/components/candidate/wording";
import { approved, fill, flow, flowHtml, noticeConfig as config, PLACEHOLDERS as ph, stageConfig, stageOf, words } from "./candidate-fixtures";
import { readSource } from "./read-source";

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
    const flowSrc = readSource("src/components/candidate/flow.tsx");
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
    expect(flowHtml({ ...stageConfig(), meeting }, { kind: "meeting" })).not.toContain("<details");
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
    const t = flow(withdrawn, { kind: "meeting" });
    expect(t).toContain("You withdrew your agreement. This stage has ended.");
    expect(t).toContain("To take part in this stage after all, contact privacy@harbourfinch.example.");
    expect(t).not.toMatch(/I agree|I decline|Withdraw my agreement|You can still agree here/);
    expect(t).toContain("Stop and delete my data");
  });

  it("R15.2: a candidate who declined before agreeing keeps the 'declined' line and may still agree", () => {
    const declined = { ...stageConfig(), meeting: { ...meeting, state: "declined" as const } };
    declined.stage = { ...declined.stage!, meetingConsent: "declined" };
    const t = flow(declined, { kind: "meeting" });
    expect(t).toContain("You declined. No transcript will be imported. You can still agree here if you change your mind.");
    expect(t).toContain("I agree");
    expect(t).not.toContain("This stage has ended");
  });

  it("R15.2: withdrawing from the agreed state never reuses 'declined', and a first decline is not a withdrawal", () => {
    const page = readSource("src/components/candidate/meeting-consent.tsx");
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
    const flowSrc = readSource("src/components/candidate/flow.tsx");
    expect(flowSrc).toContain("`${W.STAGE_WITHDRAW_CONSEQUENCE}${platformLine ? ` ${platformLine}` : \"\"}`");
    expect(flowSrc.match(/platformLine=\{platformLine\(config\)\}/g)!.length).toBeGreaterThanOrEqual(4);
    expect(readSource("src/components/candidate/room.tsx")).toContain("platformLine={platformLine(config)}");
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
    expect(readSource("src/components/candidate/meeting-consent.tsx")).toContain('if (data.state === "deleted" && !config.stage) return onDeleted();');
    const flowSrc = readSource("src/components/candidate/flow.tsx");
    expect(flowSrc).toContain("if (config.stage) setDone(true);");
    expect(flowSrc).toMatch(/erase=\{config\.stage \? <WithdrawButton stages token=\{config\.token\}/);
  });

  it("the erase sends the link's token, so it works where there is no interview session (stage pages, the meeting page)", () => {
    expect(readSource("src/components/candidate/flow.tsx")).toContain("body: JSON.stringify({ token })");
    for (const file of ["flow", "room"]) expect(readSource(`src/components/candidate/${file}.tsx`)).not.toMatch(/<WithdrawButton(?![^>]*token=)/);
  });
});

describe("a stage link never carries the single-stage notice version (approved R9, r1 s2-f4 S1)", () => {
  const meeting = { providerLabel: "Zoom", meetingUrl: null, meetingAt: null, noticeVersion: "m1", needsRecording: false, state: "pending" as const };
  const noMarkLobby = { ...stageConfig(), noticeVersion: "test-version" };

  it("fails closed: with no stage marker the lobby refuses to start, with a plain message and no consent or checkbox", () => {
    const html = flowHtml(noMarkLobby, { kind: "lobby" });
    const t = words(html);
    expect(t).toContain(W.STAGE_NOT_READY.title);
    expect(t).toContain(W.STAGE_NOT_READY.text);
    expect(html).not.toContain('type="checkbox"');
    expect(t).not.toContain("I understand that an AI will interview me");
    expect(t).not.toContain("Continue to device check");
  });

  it("fails closed on the meeting consent too (it reads the meeting version)", () => {
    const html = flowHtml({ ...stageConfig(), meeting }, { kind: "meeting" });
    expect(words(html)).toContain(W.STAGE_NOT_READY.title);
    expect(html).not.toMatch(/I agree|I decline/);
  });

  it("an empty version (the page could not compose one) is refused too", () => {
    expect(stageVersionOk({ ...stageConfig(), noticeVersion: "" })).toBe(false);
  });

  it("starts normally with the stage version, and hands that version to the start request", () => {
    expect(stageVersionOk(stageConfig())).toBe(true);
    expect(flow(stageConfig(), { kind: "lobby" })).toContain("Continue to device check");
    expect(readSource("src/components/candidate/lobby.tsx")).toContain("noticeVersion: config.noticeVersion");
  });

  it("combined and single-stage links keep today's version and are never refused", () => {
    expect(stageVersionOk(config)).toBe(true);
    expect(stageVersionOk({ ...config, meeting })).toBe(true);
  });

  it("page.tsx takes the stage version from noticeVersionFor, for the AI and the meeting version alike", () => {
    const page = readSource("src/app/i/[token]/page.tsx");
    expect(page).toMatch(/import \{ noticeVersionFor(, sessionRecorded)? \} from "@\/lib\/stages\/notice";/);
    expect(page).toMatch(/const sessionNotice = known \? await noticeVersionFor\(db, found\)\.catch\(\(\) => \(stageInfo \? "" : null\)\) : null;/);
    expect(page).toMatch(/found\.kind !== "meeting"\) config\.noticeVersion = sessionNotice;/);
    expect(page).toMatch(/noticeVersion: sessionNotice \?\? effectiveMeetingNoticeVersion\(\)/);
  });
});
