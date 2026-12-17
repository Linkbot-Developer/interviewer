import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));

import { setDecision } from "@/app/dashboard/actions";
import { advanceStage, holdStage, rejectStage, shortlistStage } from "@/app/dashboard/stages/actions";
import { candidates } from "@/lib/db/schema";
import { CANNOT_DECIDE_STAGE } from "@/lib/review/ledger";
import { closeApplication, decide } from "@/lib/stages/decide";
import { candidateRow } from "../helpers/app-db";
import { ENV_EMAIL, applicationRow, applicationRows, completedStage, db, proceededStage, rate, signIn, stageSeeder, useStagesDb, type StageRow } from "./stages-b1-fixture";

const seed = stageSeeder("r2", { note: "private note" });
const decisionOf = async (id: string) => (await candidateRow(db, id)).decision;
const EVENTS = ["recruiter_advance", "recruiter_hold", "recruiter_reject", "recruiter_shortlist"] as const;

useStagesDb("stages-b1r2-blind", { larkCalendar: true });

describe("a blind rater cannot decide the stage", () => {
  it("viewer matrix, all four decisions: the first rater and unrestricted viewers decide; the blind second rater, the admin who did not rate and the second rater are refused, nothing is written", async () => {
    for (const event of EVENTS) {
      const at = event === "recruiter_shortlist" ? 1 : 0;
      const make = async (second: boolean) => {
        const drawn: Partial<StageRow> = second ? { secondRating: "requested" } : {};
        return seed(at === 1 ? [proceededStage(0), completedStage(1, drawn)] : [completedStage(0, drawn)]);
      };
      const drawn = await make(true);
      const target = drawn.ids[at]!;
      await rate(target, "first", "first@example.com", "u-first");
      const plain = await make(false);

      const blind = await decide(db, target, event, "blind@example.com", { userId: "u-blind", confirmed: true });
      expect(blind, event).toEqual({ ok: false, reason: "not_allowed", error: CANNOT_DECIDE_STAGE });
      expect(await decisionOf(target), event).toBeNull();
      expect((await applicationRows(drawn.appId)).length, event).toBe(at + 1);
      expect((await applicationRow(drawn.appId)).status).toBe("active");
      expect((await decide(db, target, event, ENV_EMAIL, { userId: null, confirmed: true })).ok, event).toBe(false);

      await rate(target, "second", "second@example.com", "u-second");
      expect((await decide(db, target, event, "second@example.com", { userId: "u-second", confirmed: true })).ok, event).toBe(false);

      expect((await decide(db, target, event, "first@example.com", { userId: "u-first", confirmed: true })).ok, event).toBe(true);
      expect((await decide(db, plain.ids[at]!, event, "other@example.com", { userId: "u-other", confirmed: true })).ok, event).toBe(true);
    }
  });

  it("the refusal is the same generic message and never says why", async () => {
    const drawn = await seed([completedStage(0, { secondRating: "requested" })]);
    await rate(drawn.ids[0]!, "first", "first@example.com", "u-first");
    const r = await decide(db, drawn.ids[0]!, "recruiter_advance", "blind@example.com", { userId: "u-blind" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).not.toMatch(/blind|rating|rater|second|drawn/i);
  });

  it("a stage after one the viewer is blind on cannot be decided either", async () => {
    const s = await seed([completedStage(0, { secondRating: "requested", decision: "proceed", decisionAt: new Date(), decisionBy: "first@example.com" }), completedStage(1)]);
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    expect((await decide(db, s.ids[1]!, "recruiter_advance", "blind@example.com", { userId: "u-blind" })).ok).toBe(false);
    expect((await decide(db, s.ids[1]!, "recruiter_hold", "first@example.com", { userId: "u-first" })).ok).toBe(true);
  });

  it("clearing a decision and closing the application are refused the same way", async () => {
    const s = await seed([completedStage(0, { secondRating: "requested", decision: "hold", decisionAt: new Date(), decisionBy: "first@example.com" })]);
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    expect((await decide(db, s.ids[0]!, "recruiter_clear_decision", "blind@example.com", { userId: "u-blind" })).ok).toBe(false);
    expect(await decisionOf(s.ids[0]!)).toBe("hold");
    expect((await closeApplication(db, s.ids[0]!, "blind@example.com", { userId: "u-blind" })).ok).toBe(false);
    expect((await applicationRow(s.appId)).status).toBe("active");
  });

  it("race: parallel decisions by a blind rater all refuse; once the second rating is done the same person is not blind and decides", async () => {
    const s = await seed([completedStage(0, { secondRating: "requested" })]);
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    const attempts = await Promise.all([
      decide(db, s.ids[0]!, "recruiter_advance", "blind@example.com", { userId: "u-blind" }),
      decide(db, s.ids[0]!, "recruiter_reject", "blind@example.com", { userId: "u-blind", confirmed: true }),
      decide(db, s.ids[0]!, "recruiter_hold", "blind@example.com", { userId: "u-blind" }),
    ]);
    expect(attempts.every((a) => !a.ok)).toBe(true);
    expect(await decisionOf(s.ids[0]!)).toBeNull();
    await db.update(candidates).set({ secondRating: "done" }).where(eq(candidates.id, s.ids[0]!));
    expect((await decide(db, s.ids[0]!, "recruiter_hold", "blind@example.com", { userId: "u-blind" })).ok).toBe(true);
  });

  it("through the real actions and the legacy wrapper: refused, nothing written", async () => {
    await signIn();
    const s = await seed([completedStage(0, { secondRating: "requested" })]);
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    for (const act of [advanceStage, holdStage, shortlistStage]) expect(await act(s.ids[0]!)).toEqual({ ok: false, error: CANNOT_DECIDE_STAGE });
    expect(await rejectStage(s.ids[0]!, { confirmed: true })).toEqual({ ok: false, error: CANNOT_DECIDE_STAGE });
    expect(await decisionOf(s.ids[0]!)).toBeNull();
    await setDecision(s.ids[0]!, "reject");
    expect(await decisionOf(s.ids[0]!)).toBeNull();
  });
});
