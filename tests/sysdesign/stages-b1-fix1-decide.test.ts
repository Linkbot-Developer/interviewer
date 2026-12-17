import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));

import { setDecision } from "@/app/dashboard/actions";
import { cancelStage, rescheduleStage, sendNextLink } from "@/app/dashboard/stages/actions";
import { candidates, jobs } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import type { EndReason } from "@/lib/interview/session";
import { candidateFromSession, generateToken, hashToken, sessionCookieValue } from "@/lib/invite";
import { getApplicationView } from "@/lib/stages/api";
import { decide } from "@/lib/stages/decide";
import { transition } from "@/lib/stages/machine";
import { inviteApplicantCore } from "@/lib/stages/invite-applicant";
import { cancelSession, importStageBlock, issueStageLink } from "@/lib/stages/links";
import { stagePresets } from "@/lib/stages/presets";
import type { StageDef } from "@/lib/stages/types";
import { candidateRow } from "../helpers/app-db";
import { D, ENV_EMAIL, H, PLAN, applicationRow, applicationRows, completedStage, db, proceededStage, rate, signIn, stageSeeder, useStagesDb, withdrawByLink } from "./stages-b1-fixture";

const SINGLE: StageDef[] = [PLAN[0]!];
const GENERIC = "You can't do that on this stage.";
const REASONS: EndReason[] = ["completed", "candidate_ended", "connection_lost", "time_limit"];
const seed = stageSeeder("f1");
const decisionOf = async (id: string) => (await candidateRow(db, id)).decision;
const reopen = (id: string) => db.update(candidates).set({ status: "started", completedAt: null }).where(eq(candidates.id, id));
const financeGuide = () => templateGuide({ title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 45 });
const insertPlannedJob = (id: string, guide: ReturnType<typeof templateGuide>, stageMode: "scheduled" | "combined", stages: StageDef[] | null) =>
  db.insert(jobs).values({ id, title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 45, language: "en-US", status: "published", guide, stageMode, stages, createdAt: new Date(), updatedAt: new Date() });

useStagesDb("stages-b1fix1-decide");

describe("A. single-stage and legacy sessions can be decided whatever ended them", () => {
  for (const legacy of [false, true]) {
    for (const reason of REASONS) {
      for (const decision of ["shortlist", "reject", "hold"] as const) {
        it(`${legacy ? "legacy row" : "single-stage application"} ended by ${reason}: ${decision}`, async () => {
          await signIn();
          const s = await seed([completedStage(0, { endedReason: reason })], { plan: SINGLE, legacy });
          const r = await setDecision(s.ids[0]!, decision);
          expect(r, "returns an outcome").toMatchObject({ ok: true });
          expect(await decisionOf(s.ids[0]!)).toBe(decision);
          if (!legacy) expect((await applicationRow(s.appId)).status).toBe({ shortlist: "shortlisted", reject: "rejected", hold: "active" }[decision]);
        });
      }
    }
  }

  it("a change of decision is ONE atomic write: shortlist -> reject -> hold -> shortlist, the application status follows", async () => {
    await signIn();
    const s = await seed([completedStage(0, { endedReason: "time_limit" })], { plan: SINGLE });
    for (const [to, decision, status] of [["shortlist", "shortlist", "shortlisted"], ["reject", "reject", "rejected"], ["hold", "hold", "active"], ["shortlist", "shortlist", "shortlisted"]] as const) {
      expect(await setDecision(s.ids[0]!, to), to).toMatchObject({ ok: true });
      expect(await decisionOf(s.ids[0]!), to).toBe(decision);
      expect((await applicationRow(s.appId)).status, to).toBe(status);
    }
    expect(await setDecision(s.ids[0]!, null)).toMatchObject({ ok: true });
    expect(await decisionOf(s.ids[0]!)).toBeNull();
    expect((await applicationRow(s.appId)).status).toBe("active");
  });

  it("a refused change keeps the old decision and returns the reason", async () => {
    await signIn();
    const s = await seed([completedStage(0, { decision: "hold", decisionAt: new Date(), decisionBy: "other@example.com" })], { plan: SINGLE });
    await reopen(s.ids[0]!);
    const r = await decide(db, s.ids[0]!, "recruiter_reject", "boss@example.com", { userId: null, replace: true });
    expect(r).toMatchObject({ ok: false, reason: "wrong_state" });
    expect(await decisionOf(s.ids[0]!)).toBe("hold");
    expect((await applicationRow(s.appId)).status).toBe("active");
  });

  it("shortlisted cannot be rejected through the machine: an explicit wrong_state refusal", () => {
    expect(transition("shortlisted", "recruiter_reject", { confirmed: true, singleStage: false } as never)).toEqual({ refused: true, reason: "wrong_state" });
  });
});

describe("B. a finished session stays readable by the candidate whatever the recruiter decided", () => {
  it("single-stage: after reject (and shortlist) the cookie still resolves for the page; strict (live-interview writes) refuses", async () => {
    await signIn();
    for (const decision of ["hold", "reject", "shortlist"] as const) {
      const key = generateToken();
      const s = await seed([completedStage(0, { sessionHash: hashToken(key) })], { plan: SINGLE });
      await setDecision(s.ids[0]!, decision);
      const cookie = sessionCookieValue(s.ids[0]!, key);
      expect((await candidateFromSession(db, cookie))?.id, `${decision}: page lookup`).toBe(s.ids[0]);
      if (decision === "reject") expect(await candidateFromSession(db, cookie, { strict: true }), "reject: strict").toBeUndefined();
    }
  });
  it("an unfinished session of a rejected application is still refused", async () => {
    const key = generateToken();
    const s = await seed([{ stageIndex: 0, status: "started", sessionHash: hashToken(key) }], { plan: SINGLE, app: { status: "rejected" } });
    expect(await candidateFromSession(db, sessionCookieValue(s.ids[0]!, key))).toBeUndefined();
  });
});

describe("C. importing into a stage that cannot take it", () => {
  it("is refused for a cancelled stage, an ended application, and a stage whose predecessor was not advanced", async () => {
    const cancelled = await seed([proceededStage(0), { stageIndex: 1, cancelledAt: new Date() }]);
    expect(await importStageBlock(db, { id: cancelled.ids[1]!, applicationId: cancelled.appId })).toMatch(/cancelled/);
    const ended = await seed([proceededStage(0), { stageIndex: 1 }], { app: { status: "rejected" } });
    expect(await importStageBlock(db, { id: ended.ids[1]!, applicationId: ended.appId })).toMatch(/ended/);
    const early = await seed([completedStage(0), { stageIndex: 1 }]);
    expect(await importStageBlock(db, { id: early.ids[1]!, applicationId: early.appId })).toMatch(/previous stage/);
    const fine = await seed([proceededStage(0), { stageIndex: 1 }]);
    expect(await importStageBlock(db, { id: fine.ids[1]!, applicationId: fine.appId })).toBeNull();
    expect(await importStageBlock(db, { id: "x", applicationId: null })).toBeNull();
  });
});

describe("G. Advance, Hold, Advance on a scheduled job", () => {
  it("the new stage row's token outlives its window by the grace, and a new link can replace an expired one", async () => {
    await signIn();
    const closeAt = Date.now() + 50 * D;
    const s = await seed([completedStage(0), { stageIndex: 1, openAt: new Date(Date.now() + 10 * D), closeAt: new Date(closeAt) }], { mode: "scheduled" });
    const opts = { userId: null, confirmed: true, acknowledged: true };
    expect((await decide(db, s.ids[0]!, "recruiter_advance", "r@example.com", opts)).ok).toBe(true);
    expect((await decide(db, s.ids[0]!, "recruiter_hold", "r@example.com", opts)).ok).toBe(true);
    expect((await applicationRows(s.appId)).find((r) => r.stageIndex === 1)!.cancelledAt).not.toBeNull();
    const adv = await decide(db, s.ids[0]!, "recruiter_advance", "r@example.com", opts);
    expect(adv.ok).toBe(true);
    const live = (await applicationRows(s.appId)).find((r) => r.stageIndex === 1 && !r.cancelledAt)!;
    expect(live.closeAt!.getTime()).toBe(closeAt);
    expect(live.tokenExpiresAt.getTime()).toBeGreaterThanOrEqual(closeAt + D);
    await db.update(candidates).set({ tokenExpiresAt: new Date(Date.now() - H), linkIssuedAt: new Date(Date.now() - 2 * D) }).where(eq(candidates.id, live.id));
    expect((await issueStageLink(db, live.id, { ttlDays: 7, regenerate: true })).ok).toBe(true);
    expect((await issueStageLink(db, live.id, { ttlDays: 7 })).ok, "sendNextLink never replaces an issued link").toBe(false);
  });
});

describe("H. later stages get no link or invitation at invite time", () => {
  it("scheduled mode: only stage 1 has a link; later rows have none issued", async () => {
    const guide = financeGuide();
    const stages = stagePresets(guide).find((p) => p.id === "three")!.stages;
    await insertPlannedJob("jobH", guide, "scheduled", stages);
    const start = Date.now() + D;
    const windows = stages.map((s, i) => ({ stageId: s.id, openAt: start + i * 3 * D, closeAt: start + i * 3 * D + 2 * D }));
    const r = await inviteApplicantCore(db, "jobH", { name: "Sam Lee", email: "h@example.com", windows }, { actor: "r@example.com", base: "https://example.test" });
    expect(r.ok).toBe(true);
    const rows = (await applicationRows(r.applicationId!)).sort((a, b) => a.stageIndex - b.stageIndex);
    expect(rows[0]!.linkIssuedAt).not.toBeNull();
    for (const later of rows.slice(1)) expect(later.linkIssuedAt, `stage ${later.stageIndex}`).toBeNull();
  });
});

describe("I. the blind rater is refused by every stage action with one generic text", () => {
  it("sendNextLink, rescheduleStage and cancelStage", async () => {
    await signIn();
    const s = await seed([completedStage(0, { secondRating: "requested" })]);
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    const results = [await sendNextLink(s.ids[0]!), await rescheduleStage(s.ids[0]!, Date.now() + D, Date.now() + 2 * D), await cancelStage(s.ids[0]!)];
    for (const r of results) expect(r).toEqual({ ok: false, error: GENERIC });
    expect((await candidateRow(db, s.ids[0]!)).cancelledAt).toBeNull();
  });
});

describe("J. decide and notes", () => {
  it("the first compare-and-set also needs the status the decision was based on (a reopened session cannot be decided from a stale read)", async () => {
    const s = await seed([completedStage(0)], { plan: SINGLE });
    await reopen(s.ids[0]!);
    const r = await decide(db, s.ids[0]!, "recruiter_reject", "r@example.com", { userId: null, confirmed: true });
    expect(r.ok).toBe(false);
    expect(await decisionOf(s.ids[0]!)).toBeNull();
  });
});

describe("cap at invite, plan validation, the application view", () => {
  const guide = financeGuide();
  const stages = stagePresets(guide).find((p) => p.id === "two")!.stages;
  const job = async (id: string, withPlan: boolean) => {
    await insertPlannedJob(id, guide, withPlan ? "scheduled" : "combined", withPlan ? stages : null);
    return id;
  };
  const ctx = { actor: "r@example.com", base: "https://example.test" };
  const winFor = (lastClose: number) => stages.map((s, i) => ({ stageId: s.id, openAt: i === stages.length - 1 ? lastClose - 2 * D : Date.now() + D, closeAt: i === stages.length - 1 ? lastClose : Date.now() + 3 * D }));
  const admin = { email: ENV_EMAIL, userId: null, isAdmin: true } as never;
  it("a window ending after created + the cap is refused, naming the cap in days", async () => {
    const j = await job("jobCap", true);
    const r = await inviteApplicantCore(db, j, { name: "Sam Lee", email: "cap1@example.com", windows: winFor(Date.now() + 181 * D) }, ctx);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toMatch(/180 days/);
    expect((await inviteApplicantCore(db, j, { name: "Sam Lee", email: "cap2@example.com", windows: winFor(Date.now() + 170 * D) }, ctx)).ok).toBe(true);
  });
  it("a malformed plan sent with the invite is refused; a plan sent for a published plan is ignored", async () => {
    const bare = await job("jobBare", false);
    const bad = [{ id: "a", title: "x".repeat(81), roundIds: ["r1"], kind: "ai", lengthMin: 20 }] as unknown as StageDef[];
    expect((await inviteApplicantCore(db, bare, { name: "Sam Lee", email: "p1@example.com", mode: "gated", stages: bad }, ctx)).ok).toBe(false);
    const huge = Array.from({ length: 11 }, (_, i) => ({ id: `s${i}`, title: "t", roundIds: ["r1"], kind: "ai" as const, lengthMin: 20 }));
    expect((await inviteApplicantCore(db, bare, { name: "Sam Lee", email: "p2@example.com", mode: "gated", stages: huge }, ctx)).ok).toBe(false);
    const planned = await job("jobPlanned", true);
    const forged = [{ id: "z", title: "Forged", roundIds: ["r1"], kind: "ai" as const, lengthMin: 5 }];
    const r = await inviteApplicantCore(db, planned, { name: "Sam Lee", email: "p3@example.com", stages: forged, windows: winFor(Date.now() + 20 * D) }, ctx);
    expect(r.ok).toBe(true);
    expect((await applicationRow(r.applicationId!)).stages).toEqual(stages);
  });
  it("ApplicationView carries meetingPlatformCount (same definition as StageContext), absent for a blind viewer", async () => {
    const meeting: StageDef[] = [PLAN[0]!, { id: "m1", title: "Talk", roundIds: ["y"], kind: "meeting", provider: "zoom", lengthMin: 40 }, { id: "m2", title: "Talk 2", roundIds: ["z"], kind: "meeting", provider: "google", lengthMin: 40 }];
    const s = await seed([completedStage(0), { stageIndex: 1, kind: "meeting", meetingProvider: "zoom" }, { stageIndex: 2, kind: "meeting", meetingProvider: "google" }], { plan: meeting, mode: "scheduled" });
    expect((await getApplicationView(db, s.appId, admin))?.meetingPlatformCount).toBe(2);
    const none = await seed([completedStage(0), { stageIndex: 1 }]);
    expect((await getApplicationView(db, none.appId, admin))?.meetingPlatformCount).toBe(0);
  });
});

describe("R2-2. a closed single-stage application cannot be changed", () => {
  it("replace is refused on a closed application and nothing moves; active, rejected, shortlisted still change", async () => {
    const s = await seed([completedStage(0, { decision: "hold", decisionAt: new Date(), decisionBy: "r" })], { plan: SINGLE, app: { status: "closed", closedAt: new Date() } });
    const r = await decide(db, s.ids[0]!, "recruiter_reject", "boss@example.com", { userId: null, replace: true });
    expect(r).toMatchObject({ ok: false, reason: "application_closed" });
    expect(await decisionOf(s.ids[0]!)).toBe("hold");
    expect((await applicationRow(s.appId)).status).toBe("closed");
    const decisionFor = { active: "hold", rejected: "reject", shortlisted: "shortlist" } as const;
    for (const status of ["active", "rejected", "shortlisted"] as const) {
      const t = await seed([completedStage(0, { decision: decisionFor[status], decisionAt: new Date(), decisionBy: "r" })], { plan: SINGLE, app: { status, closedAt: status === "active" ? null : new Date() } });
      expect((await decide(db, t.ids[0]!, "recruiter_hold", "boss@example.com", { userId: null, replace: true })).ok, status).toBe(true);
      expect((await applicationRow(t.appId)).status, status).toBe("active");
    }
  });
});

describe("R2-3. a cancelled stage keeps its token hash and its own link can still withdraw", () => {
  it("cancelSession leaves token_hash alone; withdraw-by-link then erases the application", async () => {
    const token = generateToken();
    const s = await seed([proceededStage(0), { stageIndex: 1, tokenHash: hashToken(token) }]);
    expect(await cancelSession(db, s.ids[1]!, new Date())).toBe(true);
    const after = await candidateRow(db, s.ids[1]!);
    expect(after.cancelledAt).not.toBeNull();
    expect(after.tokenHash).toBe(hashToken(token));
    const res = await withdrawByLink(token, "9.9.9.9");
    expect(res.status).toBe(200);
    expect((await applicationRows(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });
});
