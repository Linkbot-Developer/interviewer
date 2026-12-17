import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/db";
import { applications, candidates, jobs, settings } from "@/lib/db/schema";
import { templateGuide } from "@/lib/guide/mock";
import { hashToken } from "@/lib/invite";
import { decide } from "@/lib/stages/decide";
import { checkWindows, inviteApplicantCore } from "@/lib/stages/invite-applicant";
import { stagePresets } from "@/lib/stages/presets";
import { utcMsToLocal, zonedLocalToUtc } from "@/lib/stages/time";
import type { StageDef, StageMode } from "@/lib/stages/types";

// b1 step 6: inviteApplicant (design-v2 D9).

const H = 3_600_000;
const D = 24 * H;
let db: Db;
let seq = 0;
const GUIDE = templateGuide({ title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 45 });
const THREE = stagePresets(GUIDE).find((p) => p.id === "three")!.stages;
const ctx = (extra: object = {}) => ({ actor: "r@example.com", base: "https://example.test", ...extra });
const email = () => `p${++seq}@example.com`;

async function job(mode: StageMode, stages: StageDef[] | null, status: "published" | "draft" = "published") {
  const id = `ij${++seq}`;
  const input = { title: "Finance Lead", description: "x", seniority: "Senior", lengthMinutes: 45 };
  await db.insert(jobs).values({ id, ...input, language: "en-US", status, guide: GUIDE, stageMode: mode, stages, createdAt: new Date(), updatedAt: new Date() });
  return id;
}
const sessions = async (appId: string) => (await db.select().from(candidates).where(eq(candidates.applicationId, appId))).sort((a, b) => a.stageIndex - b.stageIndex);
const windows = (stages: StageDef[], start = Date.now() + D) => stages.map((s, i) => ({ stageId: s.id, openAt: start + i * 3 * D, closeAt: start + i * 3 * D + 2 * D }));

beforeAll(async () => {
  db = await openDb(`file:${path.join(mkdtempSync(path.join(tmpdir(), "interviewer-stages-invite-")), "t.db")}`);
  await db.insert(settings).values({ id: 1, retentionDays: 30, transcriptProviders: [], updatedAt: new Date() } as never).onConflictDoNothing();
});

describe("combined and gated", () => {
  it("a combined job creates one application and one session, with the link of that session", async () => {
    const j = await job("combined", null);
    const r = await inviteApplicantCore(db, j, { name: "Sam Lee", email: email() }, ctx());
    expect(r).toMatchObject({ ok: true, firstLink: expect.stringMatching(/^https:\/\/example\.test\/i\/[A-Za-z0-9_-]{20,}$/) });
    const [app] = await db.select().from(applications).where(eq(applications.id, r.applicationId!));
    expect(app).toMatchObject({ jobId: j, mode: "combined", status: "active", stages: null });
    const s = await sessions(r.applicationId!);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ stageIndex: 0, stageId: null, status: "invited", kind: "ai", linkIssuedAt: expect.any(Date) });
    expect(s[0]!.tokenHash).toBe(hashToken(r.firstLink!.split("/i/")[1]!));
  });
  it("combined single-session retention is exactly today's rule: link expiry + retention days", async () => {
    const j = await job("combined", null);
    const now = new Date();
    const r = await inviteApplicantCore(db, j, { name: "Sam Lee", email: email() }, ctx({ now }));
    const [s] = await sessions(r.applicationId!);
    expect(s!.purgeAfter!.getTime()).toBe(s!.tokenExpiresAt.getTime() + 30 * D);
  });
  it("gated creates only stage 1 and carries the time factor, never typed answers", async () => {
    const j = await job("gated", THREE);
    const r = await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), timeFactor: 150 }, ctx());
    const s = await sessions(r.applicationId!);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ stageId: THREE[0]!.id, timeFactor: 150, allowText: false });
    const [app] = await db.select().from(applications).where(eq(applications.id, r.applicationId!));
    expect(app!.stages).toHaveLength(THREE.length);
    // one application date for the whole thing, equal on the application and its session
    expect(app!.purgeAfter!.getTime()).toBe(s[0]!.purgeAfter!.getTime());
  });
  it("a gated accessibility adjustment follows the candidate: the stage created by Advance has the same extra time, and never inherits typing", async () => {
    const j = await job("gated", THREE);
    const r = await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), timeFactor: 200 }, ctx());
    const [first] = await sessions(r.applicationId!);
    // allowText: a stage invited before typed answers were retired can still hold it.
    await db.update(candidates).set({ status: "completed", completedAt: new Date(), tokenConsumedAt: new Date(), allowText: true }).where(eq(candidates.id, first!.id));
    const adv = await decide(db, first!.id, "recruiter_advance", "r@example.com", { userId: null });
    expect(adv.ok).toBe(true);
    const s = await sessions(r.applicationId!);
    expect(s).toHaveLength(2);
    expect(s[1]).toMatchObject({ stageIndex: 1, timeFactor: 200, allowText: false });
  });
  it("refuses an unpublished job, a bad name, bad email and bad time factor, and creates nothing", async () => {
    const before = (await db.select().from(applications)).length;
    const draft = await job("combined", null, "draft");
    expect(await inviteApplicantCore(db, draft, { name: "Sam Lee", email: email() }, ctx())).toMatchObject({ ok: false });
    const j = await job("combined", null);
    expect(await inviteApplicantCore(db, j, { name: "S", email: email() }, ctx())).toMatchObject({ ok: false });
    expect(await inviteApplicantCore(db, j, { name: "Sam Lee", email: "nope" }, ctx())).toMatchObject({ ok: false });
    expect(await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), timeFactor: 130 }, ctx())).toMatchObject({ ok: false });
    expect(await inviteApplicantCore(db, "missing", { name: "Sam Lee", email: email() }, ctx())).toMatchObject({ ok: false });
    expect((await db.select().from(applications)).length).toBe(before);
  });
  it("refuses a mode that needs stages when the job has none", async () => {
    const j = await job("gated", null);
    expect(await inviteApplicantCore(db, j, { name: "Sam Lee", email: email() }, ctx())).toMatchObject({ ok: false, error: expect.stringMatching(/stage plan/i) });
  });
});

describe("scheduled", () => {
  it("creates every stage as a planned session with its own window, in one batch; only stage 1 gets a link now", async () => {
    const j = await job("scheduled", THREE);
    const w = windows(THREE);
    const r = await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), windows: w, timeZone: "Europe/Berlin" }, ctx());
    expect(r.ok).toBe(true);
    const s = await sessions(r.applicationId!);
    expect(s).toHaveLength(THREE.length);
    expect(s.map((x) => [x.stageIndex, x.openAt!.getTime(), x.closeAt!.getTime()])).toEqual(w.map((x, i) => [i, x.openAt, x.closeAt]));
    expect(s[0]!.linkIssuedAt).not.toBeNull();
    expect(s.slice(1).every((x) => x.linkIssuedAt === null)).toBe(true);
    // a token lives at least until its window closes plus a day
    for (const x of s) expect(x.tokenExpiresAt.getTime()).toBeGreaterThanOrEqual(x.closeAt!.getTime() + D);
    // every session carries the application's single purge date
    expect(new Set(s.map((x) => x.purgeAfter!.getTime())).size).toBe(1);
  });
  it("refuses missing, unordered, past, overlong, duplicate and foreign windows", async () => {
    const j = await job("scheduled", THREE);
    const base = windows(THREE);
    const bad: [string, Parameters<typeof inviteApplicantCore>[2]["windows"]][] = [
      ["missing", base.slice(0, 1)],
      ["empty", []],
      ["close before open", base.map((x, i) => (i === 1 ? { ...x, closeAt: x.openAt - 1 } : x))],
      ["equal", base.map((x, i) => (i === 1 ? { ...x, closeAt: x.openAt } : x))],
      ["past close", base.map((x, i) => (i === 0 ? { ...x, openAt: Date.now() - 2 * D, closeAt: Date.now() - D } : x))],
      ["past open", base.map((x, i) => (i === 0 ? { ...x, openAt: Date.now() - D } : x))],
      ["overlap", base.map((x, i) => (i === 1 ? { ...x, openAt: base[0]!.closeAt - 1000 } : x))],
      ["over 90 days", base.map((x, i) => (i === 2 ? { ...x, closeAt: x.openAt + 91 * D } : x))],
      ["duplicate stage", [...base, base[0]!]],
      ["foreign stage", [...base, { stageId: "nope", openAt: Date.now() + D, closeAt: Date.now() + 2 * D }]],
      ["fractional", base.map((x, i) => (i === 0 ? { ...x, openAt: x.openAt + 0.5 } : x))],
    ];
    const before = (await db.select().from(applications)).length;
    for (const [label, w] of bad) expect(await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), windows: w }, ctx()), label).toMatchObject({ ok: false });
    expect((await db.select().from(applications)).length).toBe(before);
  });
  it("refuses an unknown time zone and never falls back to UTC; accepts a known one", async () => {
    const j = await job("scheduled", THREE);
    const w = windows(THREE);
    for (const tz of ["Mars/Olympus", "CEST", "GMT+2", "europe/berlin"]) {
      expect(await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), windows: w, timeZone: tz }, ctx()), tz).toMatchObject({ ok: false, error: expect.stringMatching(/time zone/i) });
    }
    expect(await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), windows: w, timeZone: "Asia/Kolkata" }, ctx())).toMatchObject({ ok: true });
    expect(await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), windows: w, candidateTimeZone: "Nope/Nope" }, ctx())).toMatchObject({ ok: false });
  });
  it("windows built from wall-clock times in Europe/Berlin, New York and Kolkata survive DST: 09:00-17:00 local on both sides of a change", () => {
    const check = (tz: string, day: string, expectOpenUtc: string) => {
      const o = zonedLocalToUtc(`${day}T09:00`, tz);
      const c = zonedLocalToUtc(`${day}T17:00`, tz);
      expect(o).toMatchObject({ ok: true });
      expect(new Date((o as { ms: number }).ms).toISOString()).toBe(expectOpenUtc);
      expect(utcMsToLocal((c as { ms: number }).ms, tz)).toBe(`${day}T17:00`);
    };
    check("Europe/Berlin", "2027-03-27", "2027-03-27T08:00:00.000Z"); // the day before the change: CET
    check("Europe/Berlin", "2027-03-28", "2027-03-28T07:00:00.000Z"); // the day of the change: CEST all day after 03:00
    check("America/New_York", "2027-03-13", "2027-03-13T14:00:00.000Z");
    check("America/New_York", "2027-03-14", "2027-03-14T13:00:00.000Z");
    check("Asia/Kolkata", "2027-03-14", "2027-03-14T03:30:00.000Z");
    // a three-day window across the change is 72 wall-clock hours minus the lost hour in UTC terms
    const a = zonedLocalToUtc("2027-03-26T09:00", "Europe/Berlin") as { ms: number };
    const b = zonedLocalToUtc("2027-03-29T09:00", "Europe/Berlin") as { ms: number };
    expect((b.ms - a.ms) / H).toBe(71);
  });
  it("checkWindows: the first stage may open now (within five minutes' slack)", () => {
    const now = new Date();
    const plan = THREE;
    const w = plan.map((s, i) => ({ stageId: s.id, openAt: now.getTime() - 60_000 + i * 3 * D, closeAt: now.getTime() + 2 * D + i * 3 * D }));
    expect(checkWindows(plan, w, "UTC", now)).toMatchObject({ ok: true });
  });
});

describe("idempotency, duplicates, atomicity", () => {
  it("the same key twice is one application and the second answer names the first", async () => {
    const j = await job("gated", THREE);
    const input = { name: "Sam Lee", email: email(), idempotencyKey: "form-123" };
    const a = await inviteApplicantCore(db, j, input, ctx());
    const b = await inviteApplicantCore(db, j, input, ctx());
    expect(a.ok && b.ok).toBe(true);
    expect(b.applicationId).toBe(a.applicationId);
    expect(b.firstLink).toBeUndefined();
    expect((await db.select().from(applications).where(eq(applications.jobId, j)))).toHaveLength(1);
    expect((await db.select().from(candidates).where(eq(candidates.jobId, j)))).toHaveLength(1);
  });
  it("parallel submits with one key create one application", async () => {
    const j = await job("scheduled", THREE);
    const input = { name: "Sam Lee", email: email(), idempotencyKey: "race-1", windows: windows(THREE) };
    const out = await Promise.all(Array.from({ length: 6 }, () => inviteApplicantCore(db, j, input, ctx())));
    expect(out.every((o) => o.ok)).toBe(true);
    expect(new Set(out.map((o) => o.applicationId)).size).toBe(1);
    expect((await db.select().from(applications).where(eq(applications.jobId, j)))).toHaveLength(1);
    expect((await db.select().from(candidates).where(eq(candidates.jobId, j)))).toHaveLength(THREE.length);
  });
  it("the same key on another job is a different application", async () => {
    const j1 = await job("combined", null);
    const j2 = await job("combined", null);
    const a = await inviteApplicantCore(db, j1, { name: "Sam Lee", email: email(), idempotencyKey: "k" }, ctx());
    const b = await inviteApplicantCore(db, j2, { name: "Sam Lee", email: email(), idempotencyKey: "k" }, ctx());
    expect(a.applicationId).not.toBe(b.applicationId);
  });
  it("the duplicate warning names other applications once each and never an application's own sessions", async () => {
    const j = await job("scheduled", THREE);
    const e = email();
    const first = await inviteApplicantCore(db, j, { name: "Sam Lee", email: e, windows: windows(THREE) }, ctx());
    expect(first.duplicateOf).toBeUndefined(); // three sessions of its own, no warning
    const second = await inviteApplicantCore(db, j, { name: "Sam Lee", email: e.toUpperCase(), windows: windows(THREE) }, ctx());
    expect(second.ok).toBe(true);
    expect(second.duplicateOf).toHaveLength(1);
    const owner = (await db.select().from(candidates).where(eq(candidates.id, second.duplicateOf![0]!)))[0]!;
    expect(owner.applicationId).toBe(first.applicationId);
  });
  it("one failing insert rolls back the whole batch: no application, no sessions", async () => {
    const j = await job("scheduled", THREE);
    let n = 0;
    // ids: application, then sessions; the third session reuses the first session's id and breaks the primary key
    const ids = ["AP", "S1", "S2", "S1"];
    const r = await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), windows: windows(THREE) }, ctx({ ids: () => `${ids[n++] ?? `x${n}`}${j}` }));
    expect(r).toMatchObject({ ok: false });
    expect((await db.select().from(applications).where(eq(applications.jobId, j)))).toHaveLength(0);
    expect((await db.select().from(candidates).where(eq(candidates.jobId, j)))).toHaveLength(0);
  });
  it("a refused invite writes no audit row, an accepted one writes one", async () => {
    const j = await job("combined", null);
    await inviteApplicantCore(db, j, { name: "S", email: email() }, ctx());
    const { auditLog } = await import("@/lib/db/schema");
    expect((await db.select().from(auditLog).where(eq(auditLog.jobId, j)))).toHaveLength(0);
    const ok = await inviteApplicantCore(db, j, { name: "Sam Lee", email: email() }, ctx());
    const rows = await db.select().from(auditLog).where(eq(auditLog.jobId, j));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "invite_created" });
    expect((await sessions(ok.applicationId!))[0]!.id).toBe(rows[0]!.candidateId);
  });
});

describe("meeting stages", () => {
  const MEET: StageDef[] = [
    { id: "screen", title: "Screen", roundIds: THREE[0]!.roundIds, kind: "ai", lengthMin: 20 },
    { id: "talk", title: "Talk", roundIds: [...THREE[1]!.roundIds, ...THREE[2]!.roundIds], kind: "meeting", provider: "zoom", lengthMin: 40 },
  ];
  it("refuses a meeting stage whose transcript provider is switched off, and creates nothing", async () => {
    const j = await job("scheduled", MEET);
    const before = (await db.select().from(applications)).length;
    expect(await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), windows: windows(MEET) }, ctx())).toMatchObject({ ok: false, error: expect.stringMatching(/switched off/i) });
    expect((await db.select().from(applications)).length).toBe(before);
  });
  it("with the provider on: the meeting session carries its join link, planned time and no extra time", async () => {
    await db.update(settings).set({ transcriptProviders: ["zoom"] as never }).where(eq(settings.id, 1));
    const j = await job("scheduled", MEET);
    const w = windows(MEET);
    const r = await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), timeFactor: 150, windows: w, meeting: [{ stageId: "talk", ref: "https://zoom.us/j/123" }] }, ctx());
    expect(r.ok).toBe(true);
    const s = await sessions(r.applicationId!);
    expect(s[1]).toMatchObject({ kind: "meeting", meetingProvider: "zoom", meetingRef: "https://zoom.us/j/123", timeFactor: 100 });
    expect(s[1]!.meetingAt!.getTime()).toBe(w[1]!.openAt);
    expect(s[0]).toMatchObject({ timeFactor: 150 });
    expect(await inviteApplicantCore(db, j, { name: "Sam Lee", email: email(), windows: w, meeting: [{ stageId: "screen" }] }, ctx())).toMatchObject({ ok: false });
  });
});
