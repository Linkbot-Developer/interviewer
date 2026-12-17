import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StageStatePage } from "@/components/candidate/stage-pages";
import type { Stage } from "@/components/candidate/types";
import * as W from "@/components/candidate/wording";
import { WITHDRAW_MESSAGE, withdrawOutcome } from "@/components/candidate/withdraw-result";
import type { StageContext } from "@/lib/stages/types";
import { approved, flow, lobbyHtml, noticeConfig as config, noticeCtx as ctx, plannedStart, stageConfig, words } from "./candidate-fixtures";
import { readSource } from "./read-source";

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

  it("shows today's job hero, consent and retention, and no stage text", () => {
    expect(text).toContain("Senior Frontend Engineer");
    expect(text).toContain("This is a 30-minute interview in English. It has 6 short parts.");
    expect(text).toContain(W.consentLabel(ctx));
    expect(text).toContain(W.keptFor(ctx).lead);
    expect(text).toContain(W.CHOICE_STOP);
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
    expect(readSource("src/components/candidate/stage-map.ts")).toMatch(/if \(!info\) return stage;/);
  });
});

describe("the stage states (R5, R6): one page each, no notice and no consent", () => {
  const stub = h("button", { type: "button" }, "Stop and delete my data");
  const page = (view: "not_open_yet" | "confirming" | "closed" | "cancelled", over: Partial<StageContext> = {}) => renderToStaticMarkup(h(StageStatePage, { config: stageConfig({ view, ...over }), view, withdraw: stub }));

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
    expect(readSource("src/components/candidate/flow.tsx")).toMatch(/<StageStatePage config=\{config\} view=\{stage\.view\} withdraw=\{<WithdrawButton stages /);
  });
});

describe("the closing page for a stage (R4, R5)", () => {
  const closed: Stage = { kind: "closed", reason: "completed" };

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
    for (const paragraph of W.withdrawnStages(ctx)) expect(t).toContain(paragraph);
  });

  it("a stage erase uses the whole-application confirmation in the light and the dark control, and calls the one withdraw route", () => {
    const flowSrc = readSource("src/components/candidate/flow.tsx");
    expect(flowSrc).toContain("stages ? W.STAGE_WITHDRAW_QUESTION : W.WITHDRAW_QUESTION");
    expect(flowSrc).toContain("stages ? `${W.STAGE_WITHDRAW_CONSEQUENCE}");
    expect(flowSrc).toContain(": W.WITHDRAW_CONSEQUENCE;");
    expect(flowSrc).toContain('"/api/interview/withdraw"');
    expect(readSource("src/components/candidate/room.tsx")).toContain("<WithdrawButton dark stages={Boolean(config.stage)}");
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
    const flowSrc = readSource("src/components/candidate/flow.tsx");
    expect(flowSrc).toContain('if (outcome === "deleted") onDone();');
    expect(flowSrc).toContain("else setError(WITHDRAW_MESSAGE[outcome]);");
    expect(flowSrc).toContain("return withdrawOutcome(response.status);");
    expect(flowSrc).toContain("return withdrawOutcome(null);");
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
