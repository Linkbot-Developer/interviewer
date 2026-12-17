import { and, eq, inArray, isNull } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));

import { POST as consentPost } from "@/app/api/meeting/consent/route";
import { applicationPseudonym } from "@/lib/audit";
import { applications, auditLog, calendarEvents, rateLimits, ratings, reports, turns } from "@/lib/db/schema";
import { generateToken, hashToken } from "@/lib/invite";
import { CALENDARS } from "@/lib/meetings/calendar";
import { effectiveMeetingNoticeVersion } from "@/lib/processors";
import { loadStageContext } from "@/lib/stages/api";
import { decide } from "@/lib/stages/decide";
import type { StageDef } from "@/lib/stages/types";
import { candidateRow } from "../helpers/app-db";
import { H, PLAN, applicationRow, applicationRows, consumeLink, db, insertLarkEvent, proceededStage, rate, stageSeeder, useStagesDb, withdrawByLink, type StageRow } from "./stages-b1-fixture";

const MEETING_PLAN: StageDef[] = [PLAN[0]!, { id: "talk", title: "Talk", roundIds: ["y"], kind: "meeting", provider: "zoom", lengthMin: 40 }, { id: "c", title: "Final", roundIds: ["z"], kind: "ai", lengthMin: 20 }];
const seed = stageSeeder("r2", { note: "private note" });

useStagesDb("stages-b1r2", { larkCalendar: true });

describe("round 3: meetingPlatformCount", () => {
  it("counts distinct meeting providers; a meeting stage without a provider is one unknown platform; 0 with no meeting stage", async () => {
    const meeting = (id: string, provider?: "zoom" | "meet" | "teams"): StageDef => ({ id, title: id, roundIds: ["x"], kind: "meeting", ...(provider ? { provider } : {}), lengthMin: 30 } as StageDef);
    const count = async (plan: StageDef[]) => {
      const s = await seed(plan.map((_, i) => ({ stageIndex: i })), { plan });
      return (await loadStageContext(db, { id: s.ids[0]! }))!;
    };
    expect(await count(PLAN)).toMatchObject({ meetingPlatformCount: 0, hasMeetingStage: false });
    expect(await count([PLAN[0]!, meeting("m1", "zoom")])).toMatchObject({ meetingPlatformCount: 1, hasMeetingStage: true });
    expect((await count([meeting("m1", "zoom"), meeting("m2", "zoom"), PLAN[0]!])).meetingPlatformCount).toBe(1);
    expect((await count([meeting("m1", "zoom"), meeting("m2", "teams"), meeting("m3", "meet")])).meetingPlatformCount).toBe(3);
    expect((await count([meeting("m1"), meeting("m2"), PLAN[0]!])).meetingPlatformCount).toBe(1);
    expect((await count([meeting("m1"), meeting("m2", "zoom")])).meetingPlatformCount).toBe(2);
  });
});

describe("D-S1: meeting consent withdrawal is stage-scoped; every other withdrawal erases the application", () => {
  const consent = (token: string, ip: string) =>
    consentPost(new Request("http://localhost/api/meeting/consent", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ token, choice: "decline", noticeVersion: effectiveMeetingNoticeVersion() }) }));
  const stubCancel = () => vi.spyOn(CALENDARS.lark, "cancel").mockResolvedValue(undefined);
  const liveEventsOf = (ids: string[]) => db.select().from(calendarEvents).where(and(inArray(calendarEvents.candidateId, ids), isNull(calendarEvents.cancelledAt)));

  async function threeStages(stage2: Partial<StageRow> = {}) {
    const token = generateToken();
    const s = await seed(
      [
        proceededStage(0),
        { stageIndex: 1, kind: "meeting", meetingProvider: "zoom", status: "completed", completedAt: new Date(), transcriptImportedAt: new Date(), consentAt: new Date(), tokenHash: hashToken(token), tokenConsumedAt: new Date(), decision: "proceed", decisionAt: new Date(), decisionBy: "r", ...stage2 },
        { stageIndex: 2 },
      ],
      { mode: "scheduled", plan: MEETING_PLAN },
    );
    for (const id of s.ids) {
      await db.insert(turns).values({ candidateId: id, seq: 0, role: "candidate", roundId: "x", text: `words of ${id}`, tMs: 0 });
      await db.insert(reports).values({ candidateId: id, report: {}, createdAt: new Date() } as never).catch(() => undefined);
      await insertLarkEvent(id, `e${id}`);
    }
    await rate(s.ids[0]!, "first", "first@example.com", "u-first");
    await rate(s.ids[1]!, "first", "first@example.com", "u-first");
    return { ...s, token };
  }

  it("withdrawing meeting consent on stage 2 of 3: stage 1 untouched, stage 2 has no transcript or notes and says 'withdrawn', stage 3 cannot be proceeded, application kept, audit row", async () => {
    stubCancel();
    const s = await threeStages();
    expect((await consent(s.token, "9.9.9.1")).status).toBe(200);
    const rows = await applicationRows(s.appId);
    const [one, two, three] = [0, 1, 2].map((i) => rows.find((r) => r.stageIndex === i)!) as [(typeof rows)[number], (typeof rows)[number], (typeof rows)[number]];
    expect(one).toMatchObject({ name: "Sam Lee", note: "private note", decision: "proceed", deletedAt: null, cancelledAt: null, consentWithdrawnAt: null });
    expect(await db.select().from(turns).where(eq(turns.candidateId, s.ids[0]!))).toHaveLength(1);
    expect(await db.select().from(ratings).where(eq(ratings.candidateId, s.ids[0]!))).toHaveLength(1);
    expect(two).toMatchObject({ name: "Deleted candidate", email: "deleted@invalid", note: null });
    expect(two.cancelledAt).not.toBeNull();
    expect(two.consentWithdrawnAt).not.toBeNull();
    expect(await db.select().from(turns).where(eq(turns.candidateId, s.ids[1]!))).toHaveLength(0);
    expect(await db.select().from(ratings).where(eq(ratings.candidateId, s.ids[1]!))).toHaveLength(0);
    expect(three.cancelledAt).not.toBeNull();
    expect((await decide(db, s.ids[2]!, "recruiter_advance", "r@example.com", { userId: null })).ok).toBe(false);
    expect((await decide(db, s.ids[1]!, "recruiter_advance", "r@example.com", { userId: null })).ok).toBe(false);
    const app = await applicationRow(s.appId);
    expect(app).toMatchObject({ deletedAt: null, status: "active" });
    expect(app.stages).not.toBeNull();
    expect((await db.select().from(auditLog)).some((a) => a.action === "candidate_data_deleted" && a.candidateId === applicationPseudonym(s.appId) && /transcript consent withdrawn/.test(a.detail ?? ""))).toBe(true);
    expect(await liveEventsOf([s.ids[1]!, s.ids[2]!])).toHaveLength(0);
    expect(await loadStageContext(db, { id: s.ids[1]! })).toMatchObject({ meetingConsent: "withdrawn", hasMeetingStage: true });
    const ai = await loadStageContext(db, { id: s.ids[0]! });
    expect(ai).toMatchObject({ hasMeetingStage: true });
    expect(ai!.meetingConsent).toBeUndefined();
  });

  it("meetingConsent: pending, agreed and declined before any import (declined sets no withdrawn mark)", async () => {
    stubCancel();
    const mk = (extra: Partial<StageRow>) => threeStages({ status: "invited", completedAt: null, transcriptImportedAt: null, tokenConsumedAt: null, decision: null, decisionAt: null, decisionBy: null, consentAt: null, ...extra });
    const pending = await mk({});
    expect(await loadStageContext(db, { id: pending.ids[1]! })).toMatchObject({ meetingConsent: "pending", hasMeetingStage: true });
    const agreed = await mk({ consentAt: new Date() });
    expect(await loadStageContext(db, { id: agreed.ids[1]! })).toMatchObject({ meetingConsent: "agreed" });
    const declined = await mk({});
    expect((await consent(declined.token, "9.9.9.4")).status).toBe(200);
    const row = await candidateRow(db, declined.ids[1]!);
    expect(row.consentDeclinedAt).not.toBeNull();
    expect(row.consentWithdrawnAt).toBeNull();
    expect(await loadStageContext(db, { id: declined.ids[1]! })).toMatchObject({ meetingConsent: "declined" });
  });

  it("'Stop and delete my data' from the meeting page (withdraw by the stage's link) erases every stage; invariant 7 holds", async () => {
    const cancel = stubCancel();
    const s = await threeStages();
    expect((await withdrawByLink(s.token, "9.9.9.2")).status).toBe(200);
    expect(cancel).toHaveBeenCalledTimes(3);
    const rows = await applicationRows(s.appId);
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.deletedAt, r.id).not.toBeNull();
      expect(r).toMatchObject({ name: "Deleted candidate", email: "deleted@invalid", note: null, purgeAfter: null, openAt: null, closeAt: null, consentWithdrawnAt: null });
      expect(r.tokenHash).not.toBe(hashToken(s.token));
    }
    expect(await liveEventsOf(s.ids)).toHaveLength(0);
    expect(await db.select().from(turns).where(inArray(turns.candidateId, s.ids))).toHaveLength(0);
    expect(await db.select().from(ratings).where(inArray(ratings.candidateId, s.ids))).toHaveLength(0);
    expect(await db.select().from(reports).where(inArray(reports.candidateId, s.ids))).toHaveLength(0);
    const app = await applicationRow(s.appId);
    expect(app).toMatchObject({ stages: null, purgeAfter: null, idempotencyKey: null });
    expect(app.deletedAt).not.toBeNull();
    const everything = JSON.stringify([await db.select().from(auditLog), rows, app]);
    expect(everything).not.toContain("sam.lee@example.com");
    expect(everything).not.toContain("Sam Lee");
    expect(everything).not.toContain("words of");
    expect((await withdrawByLink(s.token, "9.9.9.3")).status).toBe(401);
  });

  it("withdraw by an EXPIRED meeting link still erases the whole application, is rate limited and audited; an erased link is refused", async () => {
    stubCancel();
    const s = await threeStages({ status: "invited", completedAt: null, tokenConsumedAt: null, transcriptImportedAt: null, tokenExpiresAt: new Date(Date.now() - 3 * 24 * H) });
    expect((await consumeLink(s.token)).ok).toBe(false);
    expect((await withdrawByLink(s.token, "9.9.9.5")).status).toBe(200);
    expect((await applicationRows(s.appId)).every((r) => r.deletedAt)).toBe(true);
    expect((await db.select().from(auditLog)).some((a) => a.action === "candidate_data_deleted" && /link/.test(a.detail ?? ""))).toBe(true);
    expect((await db.select().from(rateLimits)).some((r) => r.key.startsWith("withdraw:ip:"))).toBe(true);
    expect((await withdrawByLink(s.token, "9.9.9.5")).status).toBe(401);
  });

  it("round 3: after withdraw by stage 2's link of 3, stages 1-3 hold no name, email, token, transcript or ratings, and the applications row holds no personal data (client idempotency key included)", async () => {
    stubCancel();
    const s = await threeStages();
    await db.update(applications).set({ idempotencyKey: "invite sam.lee@example.com Sam Lee 2026" }).where(eq(applications.id, s.appId));
    expect((await withdrawByLink(s.token, "9.9.9.7")).status).toBe(200);
    const rows = await applicationRows(s.appId);
    expect(rows).toHaveLength(3);
    const originalIds = new Set(s.ids);
    for (const r of rows) {
      expect(r.name).toBe("Deleted candidate");
      expect(r.email).toBe("deleted@invalid");
      expect(r.note).toBeNull();
      expect(r.tokenHash).not.toBe(hashToken(s.token));
      expect(r.sessionHash).toBeNull();
      expect(originalIds.has(r.id)).toBe(true);
    }
    expect(await db.select().from(turns).where(inArray(turns.candidateId, s.ids))).toHaveLength(0);
    expect(await db.select().from(ratings).where(inArray(ratings.candidateId, s.ids))).toHaveLength(0);
    const app = await applicationRow(s.appId);
    expect(app.idempotencyKey).toBeNull();
    expect(app.stages).toBeNull();
    expect(app.purgeAfter).toBeNull();
    expect(app.closedAt).toBeNull();
    expect(JSON.stringify(app)).not.toMatch(/sam|lee|example\.com|invite /i);
    expect(JSON.stringify(rows)).not.toMatch(/sam\.lee|Sam Lee|words of/);
  });

  it("withdraw by an expired AI link erases the whole application too", async () => {
    const token = generateToken();
    const s = await seed([{ stageIndex: 0, tokenHash: hashToken(token), tokenExpiresAt: new Date(Date.now() - 24 * H) }, { stageIndex: 1 }]);
    expect((await withdrawByLink(token, "9.9.9.6")).status).toBe(200);
    expect((await applicationRows(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });
});
