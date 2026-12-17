import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => (await import("../helpers/next-request")).nextHeaders());
vi.mock("next/navigation", async () => (await import("../helpers/next-request")).nextNavigation());
vi.mock("next/cache", async () => (await import("../helpers/next-request")).nextCache());
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: () => undefined }));

import { saveSettings } from "@/app/dashboard/actions";
import { POST as withdrawPost } from "@/app/api/interview/withdraw/route";
import { POST as consentPost } from "@/app/api/meeting/consent/route";
import { authenticate, startSession } from "@/lib/auth";
import { auditLog, calendarEvents, settings } from "@/lib/db/schema";
import { CANDIDATE_COOKIE, generateToken, hashToken } from "@/lib/invite";
import { retryCancellations } from "@/lib/meetings/calendar";
import { effectiveMeetingNoticeVersion } from "@/lib/processors";
import { recomputeRetention } from "@/lib/retention";
import { cancelStagesFrom } from "@/lib/stages/links";
import { noticeVersionFor } from "@/lib/stages/notice";
import type { StageDef } from "@/lib/stages/types";
import { candidateRow } from "../helpers/app-db";
import { fd } from "../helpers/form";
import { jar } from "../helpers/next-request";
import { appRow, D, db, done, ENV_EMAIL, ENV_PASSWORD, PLAN, seed, sessionsOf, useRetentionDb } from "./stages-retention-fixture";

useRetentionDb();

describe("lowering retention on a 3-stage application, through saveSettings", () => {
  async function signIn() {
    const who = await authenticate(ENV_EMAIL, ENV_PASSWORD);
    await startSession(who!.email, who!.userId);
  }
  const form = (days: number) => fd({ agencyName: "Agency", accentColor: "#2f5bea", retentionDays: String(days) });
  it("moves every session and the application to one earlier date; a raise moves nothing", async () => {
    await signIn();
    await db.update(settings).set({ retentionDays: 30 }).where(eq(settings.id, 1));
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(Date.now() - 2 * D), decisionBy: "r" }), done(1), { stageIndex: 2 }]);
    const single = await seed([done(0)], { stages: null });
    await recomputeRetention(db, s.appId);
    const before = (await sessionsOf(s.appId))[0]!.purgeAfter!.getTime();
    const singleBefore = (await sessionsOf(single.appId))[0]!.purgeAfter!.getTime();
    expect(await saveSettings(null, form(60))).toMatchObject({ ok: true });
    expect((await sessionsOf(s.appId))[0]!.purgeAfter!.getTime()).toBe(before);
    const lowered = await saveSettings(null, form(5));
    expect(lowered).toMatchObject({ ok: true });
    const rows = await sessionsOf(s.appId);
    const app = await appRow(s.appId);
    expect(new Set([...rows.map((r) => r.purgeAfter!.getTime()), app.purgeAfter!.getTime()]).size).toBe(1);
    expect(rows[0]!.purgeAfter!.getTime()).toBeLessThan(before);
    expect((await sessionsOf(single.appId))[0]!.purgeAfter!.getTime()).toBeLessThanOrEqual(singleBefore);
    await db.update(settings).set({ retentionDays: 30 }).where(eq(settings.id, 1));
  });
});

describe("withdraw by token", () => {
  const req = (body: unknown, ip = "7.7.7.7") => new Request("http://localhost/api/interview/withdraw", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });
  it("a candidate whose stage has not started can erase everything with the link, and it is audited", async () => {
    const token = generateToken();
    const s = await seed([done(0), { stageIndex: 1, tokenHash: hashToken(token) }]);
    const res = await withdrawPost(req({ token }));
    expect(res.status).toBe(200);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
    const audit = (await db.select().from(auditLog)).filter((a) => a.action === "candidate_data_deleted" && /link/.test(a.detail ?? ""));
    expect(audit.length).toBeGreaterThan(0);
    expect((await withdrawPost(req({ token }))).status).toBe(401);
  });
  it("is rate limited per address, counting every attempt of this kind", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 14; i++) codes.push((await withdrawPost(req({ token: generateToken() }, "8.8.8.8"))).status);
    expect(codes).toEqual([...Array(10).fill(401), ...Array(4).fill(429)]);
  });
  it("works for a cancelled stage's cookie session and for a rejected application", async () => {
    const key = generateToken();
    const s = await seed([done(0, { decision: "reject", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, status: "started", sessionHash: hashToken(key), cancelledAt: new Date() }], { status: "rejected" });
    jar.set(CANDIDATE_COOKIE, `${s.ids[1]}.${key}`);
    expect((await withdrawPost(new Request("http://localhost/api/interview/withdraw", { method: "POST" }))).status).toBe(200);
    expect((await sessionsOf(s.appId)).every((r) => r.deletedAt)).toBe(true);
  });
});

describe("meeting decline in a multi-stage application", () => {
  const MEETING_PLAN: StageDef[] = [PLAN[0]!, { id: "talk", title: "Talk", roundIds: ["y"], kind: "meeting", provider: "zoom", lengthMin: 40 }, PLAN[2]!];
  const consent = (token: string, choice: string, ip: string, noticeVersion: string) =>
    consentPost(new Request("http://localhost/api/meeting/consent", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ token, choice, noticeVersion }) }));

  it("a decline BEFORE agreeing cancels nothing and deletes nothing, and the candidate can still agree afterwards", async () => {
    const token = generateToken();
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, kind: "meeting", meetingProvider: "zoom", tokenHash: hashToken(token) }, { stageIndex: 2 }], { stages: MEETING_PLAN, mode: "scheduled" });
    const version = await noticeVersionFor(db, { applicationId: s.appId, kind: "meeting" });
    expect((await consent(token, "decline", "5.5.5.1", version)).status).toBe(200);
    const rows = await sessionsOf(s.appId);
    for (const r of rows) {
      expect(r.cancelledAt, `stage ${r.stageIndex}`).toBeNull();
      expect(r.deletedAt, `stage ${r.stageIndex}`).toBeNull();
    }
    expect(rows.find((r) => r.stageIndex === 1)).toMatchObject({ name: "Sam Lee", consentWithdrawnAt: null });
    expect(rows.find((r) => r.stageIndex === 1)!.consentDeclinedAt).not.toBeNull();
    expect((await consent(token, "agree", "5.5.5.2", version)).status).toBe(200);
    const after = await candidateRow(db, s.ids[1]!);
    expect(after.consentAt).not.toBeNull();
    expect(after.consentDeclinedAt).toBeNull();
  });
  it("withdrawing consent that was given (no import yet) cancels this stage and the ones after it and leaves earlier stages and the application", async () => {
    const token = generateToken();
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, kind: "meeting", meetingProvider: "zoom", tokenHash: hashToken(token), consentAt: new Date() }, { stageIndex: 2 }], { stages: MEETING_PLAN, mode: "scheduled" });
    const res = await consent(token, "decline", "5.5.5.5", effectiveMeetingNoticeVersion());
    expect(res.status).toBe(200);
    const rows = await sessionsOf(s.appId);
    expect(rows.find((r) => r.stageIndex === 1)!.consentWithdrawnAt).not.toBeNull();
    expect(rows.find((r) => r.stageIndex === 0)!.cancelledAt).toBeNull();
    expect(rows.find((r) => r.stageIndex === 0)!.deletedAt).toBeNull();
    expect(rows.find((r) => r.stageIndex === 1)!.cancelledAt).not.toBeNull();
    expect(rows.find((r) => r.stageIndex === 2)!.cancelledAt).not.toBeNull();
    expect((await appRow(s.appId)).deletedAt).toBeNull();
  });
  it("after an import, erases that stage's data only, cancels the later stages and keeps the application", async () => {
    const token = generateToken();
    const s = await seed([done(0, { decision: "proceed", decisionAt: new Date(), decisionBy: "r" }), { stageIndex: 1, kind: "meeting", meetingProvider: "zoom", status: "completed", transcriptImportedAt: new Date(), consentAt: new Date(), tokenHash: hashToken(token) }, { stageIndex: 2 }], { stages: MEETING_PLAN, mode: "scheduled" });
    await consent(token, "decline", "5.5.5.6", effectiveMeetingNoticeVersion());
    const rows = await sessionsOf(s.appId);
    expect(rows.find((r) => r.stageIndex === 0)).toMatchObject({ name: "Sam Lee", deletedAt: null });
    expect(rows.find((r) => r.stageIndex === 1)).toMatchObject({ name: "Deleted candidate" });
    expect(rows.find((r) => r.stageIndex === 1)!.cancelledAt).not.toBeNull();
    expect(rows.find((r) => r.stageIndex === 2)!.cancelledAt).not.toBeNull();
    expect((await appRow(s.appId)).deletedAt).toBeNull();
    expect(cancelStagesFrom).toBeTypeOf("function");
  });
});

describe("calendar withdrawal for cancelled and rejected stages", () => {
  it("retryCancellations picks up an uncancelled event of a cancelled session or a rejected application, not of an active one", async () => {
    const s = await seed([done(0), { stageIndex: 1, cancelledAt: new Date() }, { stageIndex: 2 }]);
    const r = await seed([done(0), { stageIndex: 1 }], { status: "rejected" });
    const a = await seed([done(0), { stageIndex: 1 }]);
    const mk = async (candidateId: string) => db.insert(calendarEvents).values({ id: `ev${candidateId}`, candidateId, provider: "google", eventId: "e1", calendarId: "c1", startsAt: new Date(), endsAt: new Date(), timeZone: "UTC", createdAt: new Date() } as never);
    await mk(s.ids[1]!);
    await mk(r.ids[1]!);
    await mk(a.ids[1]!);
    const attempted = await retryCancellations(db, 50);
    expect(attempted).toBe(2);
  });
});
