import { beforeEach, describe, expect, it } from "vitest";
import { allowedMinutes } from "@/lib/interview/session";
import { decideDirective, initialState } from "@/lib/interview/state";
import { createDeviceValue, verifyDeviceValue } from "@/lib/session-token";
import type { Guide } from "@/lib/guide/schema";

const guide = {
  rounds: [
    { id: "r1", type: "intro", title: "Intro", goal: "g", minutes: 4, questions: ["q1?", "q2?", "q3?"], competencies: [] },
    { id: "r2", type: "experience", title: "Past", goal: "g", minutes: 10, questions: ["q1?", "q2?", "q3?"], competencies: [] },
    { id: "r3", type: "wrapup", title: "Wrap", goal: "g", minutes: 2, questions: ["q1?", "q2?", "q3?"], competencies: [] },
  ],
} as unknown as Guide;

// Round 1 with its must-ask question already asked and two optional questions still to come. Without that, an unasked
// must-ask question holds the round open past its time, and with everything asked the round is simply finished.
const optionalLeft = structuredClone(guide);
optionalLeft.rounds[0]!.questionRules = { "q1?": { core: true, mustAsk: true, budgetSeconds: 10 }, "q2?": { core: true, mustAsk: false, budgetSeconds: 10 }, "q3?": { core: true, mustAsk: false, budgetSeconds: 10 } };

describe("extra time", () => {
  it("stretches the total allowance", () => {
    expect(allowedMinutes({ lengthMinutes: 30 }, { timeFactor: 100 })).toBe(30);
    expect(allowedMinutes({ lengthMinutes: 30 }, { timeFactor: 150 })).toBe(45);
    expect(allowedMinutes({ lengthMinutes: 15 }, { timeFactor: 125 })).toBe(18.75);
  });

  it("keeps a candidate with 50% extra time in the round after the standard budget has passed", () => {
    const state = { ...initialState(), askedInRound: 1, seedIndex: 1 };
    const fiveMinutes = 5 * 60_000; // round 1 is planned at 4 minutes
    expect(decideDirective(state, optionalLeft, fiveMinutes, 30)).toMatchObject({ kind: "must_advance", reason: "round_time" });
    expect(decideDirective(state, optionalLeft, fiveMinutes, 45, 1.5).kind).not.toBe("must_advance");
    expect(decideDirective(state, optionalLeft, 6.1 * 60_000, 45, 1.5)).toMatchObject({ kind: "must_advance", reason: "round_time" });
  });

  it("moves to the wrap-up only when the stretched total is used", () => {
    const state = { ...initialState(), askedInRound: 1, roundStartedMs: 29 * 60_000, seedIndex: 1 };
    expect(decideDirective(state, optionalLeft, 31 * 60_000, 30)).toMatchObject({ reason: "total_time" });
    expect(decideDirective(state, optionalLeft, 31 * 60_000, 45, 1.5).kind).not.toBe("must_advance");
    expect(decideDirective(state, optionalLeft, 45 * 60_000, 45, 1.5)).toMatchObject({ reason: "total_time" });
  });
});

describe("known-device marker", () => {
  beforeEach(() => {
    process.env.SESSION_SECRET = "unit-test-secret-that-is-long-enough-000001";
  });

  it("round-trips an id it issued", () => {
    const value = createDeviceValue("abcdefghijklmnopqrstuvwx")!;
    expect(verifyDeviceValue(value)).toBe("abcdefghijklmnopqrstuvwx");
  });

  it("rejects a forged, altered or malformed marker", () => {
    const value = createDeviceValue("abcdefghijklmnopqrstuvwx")!;
    expect(verifyDeviceValue("abcdefghijklmnopqrstuvwx.AAAA")).toBeNull();
    expect(verifyDeviceValue(value.replace("abcdefgh", "zzzzzzzz"))).toBeNull();
    expect(verifyDeviceValue("no-dot")).toBeNull();
    expect(verifyDeviceValue(undefined)).toBeNull();
    process.env.SESSION_SECRET = "another-secret-that-is-long-enough-00000002";
    expect(verifyDeviceValue(value)).toBeNull();
  });
});

import { createInvite, consumeInvite } from "@/lib/invite";
import { runTurn, TypedAnswerRefused } from "@/lib/interview/engine";
import { openDb } from "@/lib/db";
import { jobs } from "@/lib/db/schema";
import { eq } from "drizzle-orm";

describe("voice-only interviews", () => {
  async function setup(allowText: boolean) {
    const db = await openDb(":memory:");
    await db.insert(jobs).values({ id: "j1", title: "Role", description: "A role description that is long enough.", seniority: "mid", lengthMinutes: 30, language: "en-US", guide, status: "published", createdAt: new Date(), updatedAt: new Date() } as typeof jobs.$inferInsert);
    const { candidate, token } = await createInvite(db, { jobId: "j1", name: "Test Person", email: "t@example.com", ttlDays: 7, allowText });
    const [job] = await db.select().from(jobs).where(eq(jobs.id, "j1"));
    return { db, candidate, token, job: job! };
  }

  it("refuses to start in text mode unless the recruiter allowed typing, and leaves the link usable", async () => {
    const { db, token } = await setup(false);
    expect(await consumeInvite(db, token, { mode: "text", state: initialState() })).toEqual({ ok: false, reason: "voice_only" });
    expect((await consumeInvite(db, token, { mode: "voice", state: initialState() })).ok).toBe(true);
  });

  it("starts in text mode when typing was allowed", async () => {
    const { db, token } = await setup(true);
    expect((await consumeInvite(db, token, { mode: "text", state: initialState() })).ok).toBe(true);
  });

  it("refuses a typed answer from a voice-only candidate", async () => {
    const { db, token, job } = await setup(false);
    const started = await consumeInvite(db, token, { mode: "voice", state: initialState() });
    if (!started.ok) throw new Error("did not start");
    await expect(runTurn(db, started.candidate, job, { kind: "answer", text: "typed text", source: "text" })).rejects.toBeInstanceOf(TypedAnswerRefused);
  });
});

import { summarizeIntegrity } from "@/lib/integrity";

describe("session signal summary", () => {
  it("counts switches, time away and typed text", () => {
    const sum = summarizeIntegrity([
      { type: "tab_hidden", detail: "away for 12s" },
      { type: "window_blur", detail: "away for 40s" },
      { type: "window_blur", detail: "away for 3s" },
      { type: "typed_text", detail: "what is a " },
      { type: "typed_text", detail: "closure" },
      { type: "paste", detail: null },
      { type: "copy", detail: "copy" },
      { type: "shortcut", detail: "Ctrl+V" },
      { type: "extra_display", detail: null },
      { type: "tab_blur", detail: "away for 5s" },
    ]);
    expect(sum).toMatchObject({ tabSwitches: 2, windowSwitches: 2, awaySeconds: 60, longestAwaySeconds: 40, typedText: "what is a closure", typedCharacters: 17, pastes: 1, copies: 1, shortcuts: 1, extraDisplay: true });
  });
});

import { scrubLogArg } from "@/lib/log";

describe("log scrubber", () => {
  it("removes database parameters from error objects and strings", () => {
    const err = Object.assign(new Error('Failed query: update "candidates" set "note" = ? where id = ?\nparams: SECRET she is pregnant,c2'), { params: ["SECRET she is pregnant", "c2"], query: "update" });
    const out = JSON.stringify(scrubLogArg(err));
    expect(out).not.toContain("SECRET");
    expect(out).toContain("Failed query");
    expect(String(scrubLogArg("x failed\nparams: SECRET,1"))).not.toContain("SECRET");
    const plain = new Error("ordinary failure");
    expect(scrubLogArg(plain)).toBe(plain);
    const inner = Object.assign(new Error("Failed query: x\nparams: SECRET"), { params: ["SECRET"] });
    for (const wrapped of [{ error: inner }, [inner], new Error("outer", { cause: inner }), { a: { b: { params: ["SECRET"] } } }]) {
      expect(JSON.stringify(scrubLogArg(wrapped)) + String((scrubLogArg(wrapped) as Error)?.stack ?? "")).not.toContain("SECRET");
    }
  });
});
